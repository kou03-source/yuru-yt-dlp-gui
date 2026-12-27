const $ = (id) => document.getElementById(id);

let currentJobId = null;
let pollTimer = null;
let currentMode = "video";

// ---------- テーマ ----------
function applyTheme(mode) {
  document.documentElement.classList.toggle("dark", mode === "dark");
  $("themeBtn").textContent = mode === "dark" ? "☀️" : "🌙";
}
function initTheme() {
  const saved = localStorage.getItem("ytdlp_theme");
  const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  const mode = saved || (prefersDark ? "dark" : "light");
  applyTheme(mode);
}
$("themeBtn").addEventListener("click", () => {
  const isDark = document.documentElement.classList.contains("dark");
  const next = isDark ? "light" : "dark";
  applyTheme(next);
  localStorage.setItem("ytdlp_theme", next);
});
initTheme();

// ---------- トースト ----------
let toastTimer = null;
function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
}

// ---------- モード切替 (動画/音声) ----------
document.querySelectorAll(".seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    currentMode = btn.dataset.mode;
    $("qualityBlock").style.display = currentMode === "audio" ? "none" : "block";
  });
});

// ---------- 字幕トグル ----------
$("subsCheck").addEventListener("change", (e) => {
  $("subLangsRow").style.display = e.target.checked ? "block" : "none";
});

// ---------- URL貼り付け ----------
$("pasteBtn").addEventListener("click", async () => {
  try {
    const text = await navigator.clipboard.readText();
    $("urlInput").value = text.trim();
  } catch (e) {
    showToast("クリップボードを読み取れませんでした");
  }
});

// ---------- フォルダ選択 ----------
$("chooseFolderBtn").addEventListener("click", async () => {
  const res = await fetch("/api/choose-folder", { method: "POST" });
  const data = await res.json();
  if (data.path) $("outputDir").value = data.path;
});

// ---------- 設定モーダル ----------
async function loadSettings() {
  const res = await fetch("/api/settings");
  const cfg = await res.json();
  $("ytdlpPath").value = cfg.ytdlp_path || "";
  $("ffmpegPath").value = cfg.ffmpeg_path || "";
  $("outputDir").value = cfg.output_dir || "";

  const ytStatus = $("ytdlpStatus");
  if (cfg.ytdlp_found) {
    ytStatus.textContent = "✅ 見つかりました: " + cfg.ytdlp_path;
    ytStatus.className = "status-line ok";
  } else {
    ytStatus.textContent = "⚠️ yt-dlp.exe が見つかりません。下に場所を入力してください。";
    ytStatus.className = "status-line ng";
  }

  const ffStatus = $("ffmpegStatus");
  if (cfg.ffmpeg_found) {
    ffStatus.textContent = "✅ 見つかりました: " + cfg.ffmpeg_path;
    ffStatus.className = "status-line ok";
  } else {
    ffStatus.textContent = "ℹ️ 未設定（自動検出できませんでした。高画質結合やmp3変換で必要になることがあります）";
    ffStatus.className = "status-line";
  }

  if (!cfg.ytdlp_found) {
    $("settingsModal").classList.add("show");
  }
}

$("settingsBtn").addEventListener("click", () => $("settingsModal").classList.add("show"));
$("settingsCancelBtn").addEventListener("click", () => $("settingsModal").classList.remove("show"));
$("settingsModal").addEventListener("click", (e) => {
  if (e.target === $("settingsModal")) $("settingsModal").classList.remove("show");
});

$("settingsSaveBtn").addEventListener("click", async () => {
  const body = {
    ytdlp_path: $("ytdlpPath").value,
    ffmpeg_path: $("ffmpegPath").value,
    output_dir: $("outputDir").value,
  };
  await fetch("/api/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  showToast("設定を保存しました");
  $("settingsModal").classList.remove("show");
  loadSettings();
});

// ---------- ログ表示切替 ----------
let logOpen = false;
$("logToggle").addEventListener("click", () => {
  logOpen = !logOpen;
  $("logBox").style.display = logOpen ? "block" : "none";
  $("logToggle").textContent = (logOpen ? "▼" : "▶") + " ログを表示";
});

// ---------- ダウンロード開始 ----------
$("downloadBtn").addEventListener("click", startDownload);
$("urlInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") startDownload();
});

async function startDownload() {
  const url = $("urlInput").value.trim();
  if (!url) {
    showToast("URLを入力してください");
    return;
  }

  const payload = {
    url,
    mode: currentMode,
    quality: $("qualitySelect").value,
    subtitles: $("subsCheck").checked,
    sub_langs: $("subLangs").value || "ja,en",
    playlist: $("playlistCheck").checked,
    thumbnail: $("thumbnailCheck").checked,
    output_dir: $("outputDir").value,
  };

  $("downloadBtn").disabled = true;
  $("downloadBtn").textContent = "開始しています...";
  $("progressCard").style.display = "block";
  $("openFolderBtn").style.display = "none";
  $("logBox").textContent = "";
  $("progressFill").style.width = "0%";
  $("percentText").textContent = "0%";
  $("stageText").textContent = "準備中...";
  $("filenameText").textContent = "";
  $("speedEtaText").textContent = "";

  try {
    const res = await fetch("/api/download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (data.error) {
      showToast(data.error);
      resetDownloadBtn();
      return;
    }
    currentJobId = data.job_id;
    pollStatus();
  } catch (e) {
    showToast("通信エラーが発生しました");
    resetDownloadBtn();
  }
}

function resetDownloadBtn() {
  $("downloadBtn").disabled = false;
  $("downloadBtn").innerHTML = '<span class="btn-emoji">⬇️</span> ダウンロード開始';
}

function pollStatus() {
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    if (!currentJobId) return;
    const res = await fetch(`/api/status/${currentJobId}`);
    if (!res.ok) return;
    const job = await res.json();

    $("progressFill").style.width = job.percent + "%";
    $("percentText").textContent = job.percent.toFixed(1) + "%";
    $("stageText").textContent = job.stage || "処理中";
    $("filenameText").textContent = job.filename || "";
    const speedEta = [job.speed, job.eta ? "ETA " + job.eta : ""].filter(Boolean).join(" / ");
    $("speedEtaText").textContent = speedEta;
    $("logBox").textContent = job.log.join("\n");
    if (logOpen) $("logBox").scrollTop = $("logBox").scrollHeight;

    if (job.status === "done") {
      clearInterval(pollTimer);
      resetDownloadBtn();
      $("stageText").textContent = "🎉 完了しました！";
      $("openFolderBtn").style.display = "inline-block";
      $("openFolderBtn").dataset.path = job.output_dir;
      showToast("ダウンロードが完了しました！");
    } else if (job.status === "error") {
      clearInterval(pollTimer);
      resetDownloadBtn();
      $("stageText").textContent = "❌ エラーが発生しました";
      showToast("エラーが発生しました。ログを確認してください。");
    } else if (job.status === "canceled") {
      clearInterval(pollTimer);
      resetDownloadBtn();
      $("stageText").textContent = "キャンセルしました";
    }
  }, 800);
}

$("cancelBtn").addEventListener("click", async () => {
  if (!currentJobId) return;
  await fetch(`/api/cancel/${currentJobId}`, { method: "POST" });
});

$("openFolderBtn").addEventListener("click", async () => {
  const path = $("openFolderBtn").dataset.path;
  await fetch("/api/open-folder", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  });
});

loadSettings();
