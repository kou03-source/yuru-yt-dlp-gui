const DEFAULTS = {
  mode: "video",
  quality: "1080",
  audio_format: "mp3",
  playlist: false,
  thumbnail: false,
  subtitles: false,
  sub_langs: "ja,en",
};
const PORTS = [5000, 5001, 5002, 5003, 5004, 5005, 5006, 5007, 5008, 5009];

const $ = (id) => document.getElementById(id);
let currentMode = "video";
let serverPort = null;

// ---------- サーバー ----------
async function findServerPort(force) {
  if (serverPort && !force) return serverPort;
  serverPort = null;
  for (const port of PORTS) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/ping`, {
        cache: "no-store",
        signal: AbortSignal.timeout(1000),
      });
      const data = await res.json();
      if (data && data.app === "yt-dlp-gui") {
        serverPort = port;
        return port;
      }
    } catch (e) {}
  }
  return null;
}

function showServerStatus(ok, text) {
  const el = $("serverStatus");
  el.className = "status " + (ok ? "ok" : "ng");
  el.textContent = text;
}

// ---------- 表示切替 ----------
function applyMode(mode) {
  currentMode = mode;
  document.querySelectorAll("#modeSeg button").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === mode);
  });
  $("qualityBlock").classList.toggle("hidden", mode === "audio");
  $("audioBlock").classList.toggle("hidden", mode !== "audio");
}

document.querySelectorAll("#modeSeg button").forEach((btn) => {
  btn.addEventListener("click", () => applyMode(btn.dataset.mode));
});

// ---------- 設定の読み込み ----------
async function load() {
  const { settings } = await chrome.storage.sync.get("settings");
  const s = { ...DEFAULTS, ...(settings || {}) };
  $("quality").value = s.quality;
  $("audio_format").value = s.audio_format;
  $("playlist").checked = !!s.playlist;
  $("thumbnail").checked = !!s.thumbnail;
  $("subtitles").checked = !!s.subtitles;
  $("sub_langs").value = s.sub_langs || "ja,en";
  applyMode(s.mode === "audio" ? "audio" : "video");

  // 保存先フォルダはアプリ側の設定を読み込む
  const port = await findServerPort();
  if (port) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/settings`, { cache: "no-store" });
      const cfg = await res.json();
      $("output_dir").value = cfg.output_dir || "";
      showServerStatus(true, `✅ アプリに接続できました（ポート ${port}）`);
    } catch (e) {}
  } else {
    showServerStatus(false, "⚠️ アプリが見つかりません。yt-dlp-gui フォルダの start.bat をダブルクリックして起動してください。");
  }
}

// ---------- 保存 ----------
async function save() {
  const settings = {
    mode: currentMode,
    quality: $("quality").value,
    audio_format: $("audio_format").value,
    playlist: $("playlist").checked,
    thumbnail: $("thumbnail").checked,
    subtitles: $("subtitles").checked,
    sub_langs: $("sub_langs").value.trim() || "ja,en",
  };
  await chrome.storage.sync.set({ settings });

  // 保存先フォルダはアプリ側にも保存する
  const out = $("output_dir").value.trim();
  if (out) {
    const port = await findServerPort();
    if (port) {
      try {
        await fetch(`http://127.0.0.1:${port}/api/settings`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ output_dir: out }),
        });
      } catch (e) {}
    }
  }

  $("msg").textContent = "保存しました ✓";
  setTimeout(() => ($("msg").textContent = ""), 2000);
}

$("save").addEventListener("click", save);

// ---------- 接続テスト ----------
$("test").addEventListener("click", async () => {
  showServerStatus(true, "接続を確認しています...");
  const port = await findServerPort(true);
  if (port) {
    showServerStatus(true, `✅ アプリに接続できました（ポート ${port}）`);
  } else {
    showServerStatus(false, "⚠️ アプリが見つかりません。yt-dlp-gui フォルダの start.bat をダブルクリックして起動してください。");
  }
});

// ---------- フォルダ選択 ----------
$("chooseFolder").addEventListener("click", async () => {
  const port = await findServerPort();
  if (!port) {
    showServerStatus(false, "⚠️ 先にアプリ（start.bat）を起動してください。");
    return;
  }
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/choose-folder`, { method: "POST" });
    const data = await res.json();
    if (data.path) $("output_dir").value = data.path;
  } catch (e) {
    showServerStatus(false, "フォルダ選択ダイアログを開けませんでした。");
  }
});

load();
