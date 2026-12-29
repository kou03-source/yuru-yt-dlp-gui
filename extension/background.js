// ゆるダウンローダー Chrome拡張 - バックグラウンド処理

const DEFAULT_SETTINGS = {
  mode: "video",
  quality: "1080",
  audio_format: "mp3",
  playlist: false,
  thumbnail: false,
  subtitles: false,
  sub_langs: "ja,en",
};

const PORTS = [5000, 5001, 5002, 5003, 5004, 5005, 5006, 5007, 5008, 5009];
const POLL_MS = 700;

let cachedPort = null;
const timers = new Map(); // jobId -> timeout id

// ---------- 設定 ----------
async function getSettings() {
  const { settings } = await chrome.storage.sync.get("settings");
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

// ---------- サーバー探索 ----------
async function ping(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/ping`, {
      signal: AbortSignal.timeout(1200),
      cache: "no-store",
    });
    if (!res.ok) return false;
    const data = await res.json();
    return data && data.app === "yt-dlp-gui";
  } catch (e) {
    return false;
  }
}

async function findServer() {
  if (cachedPort && (await ping(cachedPort))) return cachedPort;
  cachedPort = null;
  for (const port of PORTS) {
    if (await ping(port)) {
      cachedPort = port;
      return port;
    }
  }
  return null;
}

// ---------- バッジ・通知 ----------
function setBadge(tabId, text, color, title) {
  const opts = tabId ? { tabId } : {};
  chrome.action.setBadgeText({ ...opts, text: text || "" }).catch(() => {});
  if (color) chrome.action.setBadgeBackgroundColor({ ...opts, color }).catch(() => {});
  if (title) chrome.action.setTitle({ ...opts, title }).catch(() => {});
}

function clearBadgeLater(tabId, ms) {
  setTimeout(async () => {
    // 他のタブでまだダウンロード中なら、全体バッジ（⬇）に戻す
    const jobs = await activeJobs();
    const text = jobs.length ? globalBadgeText(jobs.length) : "";
    setBadge(tabId, text, jobs.length ? "#ff9500" : null, "この動画をダウンロード");
  }, ms);
}

// 進行中の全ジョブ（全タブ分）
async function activeJobs() {
  const all = await chrome.storage.session.get(null);
  const out = [];
  for (const [key, val] of Object.entries(all)) {
    if (key.startsWith("job:") && val && val.port) out.push({ jobId: key.slice(4), ...val });
  }
  return out;
}

function globalBadgeText(count) {
  return count > 1 ? `⬇${count}` : "⬇";
}

// ダウンロード中のタブ以外でも「どこかでダウンロード中」が分かるように、
// 全タブ共通のバッジ（⬇ / ⬇2 など）を出す
async function refreshGlobalBadge() {
  const jobs = await activeJobs();
  if (jobs.length > 0) {
    chrome.action.setBadgeBackgroundColor({ color: "#ff9500" }).catch(() => {});
    chrome.action.setBadgeText({ text: globalBadgeText(jobs.length) }).catch(() => {});
  } else {
    chrome.action.setBadgeText({ text: "" }).catch(() => {});
  }
  return jobs.length;
}

function notify(id, title, message) {
  chrome.notifications.create(`ytdlp-${id}-${Date.now()}`, {
    type: "basic",
    iconUrl: "icons/icon128.png",
    title,
    message,
    silent: false,
  }).catch(() => {});
}

// ---------- 同じタブでの二重ダウンロード防止 ----------
const startingTabs = new Set(); // 「ダウンロード開始」通信中のタブ

// そのタブで進行中のジョブがあれば返す（無ければ null）
async function activeJobForTab(tabId) {
  if (tabId === undefined || tabId === null) return null;
  const all = await chrome.storage.session.get(null);
  for (const [key, val] of Object.entries(all)) {
    if (key.startsWith("job:") && val && val.tabId === tabId) {
      return { jobId: key.slice(4), port: val.port, startedAt: val.startedAt || 0 };
    }
  }
  return null;
}

// ---------- ダウンロード開始 ----------
async function startDownload(url, tabId) {
  if (!url || !/^https?:\/\//i.test(url)) {
    setBadge(tabId, "!", "#888888", "このページはダウンロードできません");
    notify("invalid", "ゆるダウンローダー", "このページはダウンロードできません（動画ページを開いてから押してください）");
    clearBadgeLater(tabId, 4000);
    return;
  }

  // 同じタブで既にダウンロード中（または開始処理中）なら、重複して開始しない
  // ※ await より前に同期的に予約する（連打されても1回しか通さない）
  const hasTab = tabId !== undefined && tabId !== null;
  if (hasTab) {
    if (startingTabs.has(tabId)) return;
    startingTabs.add(tabId);
  }

  try {
    if (hasTab) {
      const active = await activeJobForTab(tabId);
      if (active) {
        // 連打（開始直後の誤クリック）は無視する
        if (Date.now() - active.startedAt < 1500) return;
        await requestStop(tabId, active);
        return;
      }
    }
    await startDownloadInner(url, tabId);
  } finally {
    if (hasTab) startingTabs.delete(tabId);
  }
}

// もう一度押されたら「停止」
async function requestStop(tabId, active) {
  try {
    const res = await fetch(`http://127.0.0.1:${active.port}/api/cancel/${active.jobId}`, { method: "POST" });
    const data = await res.json();
    if (data && data.graceful) {
      setBadge(tabId, "■", "#ff9500", "現在の動画の完了後に停止します");
      notify("stopping", "ゆるダウンローダー", "現在の動画が終わり次第、停止します（次の動画には進みません）。");
    } else {
      setBadge(tabId, "■", "#888888", "停止しています...");
      // 実際の停止確認は進捗監視側で通知する
    }
  } catch (e) {
    cachedPort = null;
    notify("stoperr", "ゆるダウンローダー", "停止の通信に失敗しました: " + e.message);
  }
}

async function startDownloadInner(url, tabId) {
  setBadge(tabId, "…", "#ff9500", "サーバーに接続中...");

  const port = await findServer();
  if (!port) {
    setBadge(tabId, "!", "#e53935", "サーバーが起動していません");
    notify(
      "noserver",
      "ゆるダウンローダーが起動していません",
      "先に yt-dlp-gui フォルダの start.bat をダブルクリックして起動してください。"
    );
    clearBadgeLater(tabId, 6000);
    return;
  }

  const settings = await getSettings();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/download`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, ...settings }),
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      setBadge(tabId, "!", "#e53935", data.error || "エラー");
      notify("error", "ゆるダウンローダー", data.error || "ダウンロードを開始できませんでした");
      clearBadgeLater(tabId, 5000);
      return;
    }
    await trackJob(tabId, data.job_id, port);
  } catch (e) {
    cachedPort = null;
    setBadge(tabId, "!", "#e53935", "通信エラー");
    notify("comm", "ゆるダウンローダー", "サーバーとの通信に失敗しました: " + e.message);
    clearBadgeLater(tabId, 5000);
  }
}

// ---------- 進捗の追跡 ----------
async function trackJob(tabId, jobId, port) {
  await chrome.storage.session.set({ [`job:${jobId}`]: { tabId, port, startedAt: Date.now() } });
  refreshGlobalBadge();
  pollJob(tabId, jobId, port);
}

function pollJob(tabId, jobId, port) {
  if (timers.has(jobId)) return;
  const tick = async () => {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/status/${jobId}`, { cache: "no-store" });
      if (!res.ok) throw new Error("status " + res.status);
      const job = await res.json();

      if (job.status === "running") {
        const pct = Math.floor(job.percent || 0);
        if (job.canceling) {
          setBadge(tabId, "■", "#ff9500", `停止待ち: ${job.stage || ""}`);
        } else {
          setBadge(tabId, pct > 0 ? `${pct}%` : "…", "#ff9500", `ダウンロード中: ${job.stage || ""} ${job.percent.toFixed(1)}%`);
        }
        timers.set(jobId, setTimeout(tick, POLL_MS));
        return;
      }

      timers.delete(jobId);
      chrome.storage.session.remove(`job:${jobId}`);
      refreshGlobalBadge();

      if (job.status === "done") {
        setBadge(tabId, "✓", "#2e7d32", "完了: " + (job.filename || ""));
        notify("done", "ダウンロード完了", job.filename || "動画を保存しました");
        clearBadgeLater(tabId, 8000);
      } else if (job.status === "canceled") {
        setBadge(tabId, "", null, "停止しました");
        notify("canceled", "停止しました", "ダウンロードを停止しました。");
        clearBadgeLater(tabId, 1500);
      } else {
        const lastLine = (job.log || []).slice().reverse().find((l) => l && !l.startsWith("$")) || "";
        setBadge(tabId, "!", "#e53935", "エラー: " + lastLine.slice(0, 60));
        notify("fail", "ダウンロード失敗", lastLine.slice(0, 200) || "エラーが発生しました");
        clearBadgeLater(tabId, 8000);
      }
    } catch (e) {
      // サーバーが落ちた等
      timers.delete(jobId);
      chrome.storage.session.remove(`job:${jobId}`);
      refreshGlobalBadge();
      setBadge(tabId, "!", "#e53935", "サーバーとの接続が切れました");
      clearBadgeLater(tabId, 5000);
    }
  };
  timers.set(jobId, setTimeout(tick, POLL_MS));
}

// ---------- ボタンクリック ----------
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab) return;
  await startDownload(tab.url, tab.id);
});

// ---------- 右クリックメニュー ----------
function setupMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "dl-link", title: "このリンクの動画をダウンロード", contexts: ["link"] });
    chrome.contextMenus.create({ id: "dl-video", title: "この動画をダウンロード", contexts: ["video", "audio"] });
    chrome.contextMenus.create({ id: "dl-page", title: "このページをダウンロード", contexts: ["page"] });
    chrome.contextMenus.create({ id: "sep", type: "separator", contexts: ["action"] });
    chrome.contextMenus.create({ id: "stop-all", title: "進行中のダウンロードをすべて停止", contexts: ["action"] });
    chrome.contextMenus.create({ id: "open-options", title: "設定を開く", contexts: ["action"] });
  });
}

chrome.runtime.onInstalled.addListener((details) => {
  setupMenus();
  resumeJobs();
  if (details.reason === "install") {
    // 初回インストール時は設定ページを開いて案内する
    chrome.runtime.openOptionsPage();
  }
});
chrome.runtime.onStartup.addListener(resumeJobs);

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const tabId = tab ? tab.id : undefined;
  if (info.menuItemId === "open-options") {
    chrome.runtime.openOptionsPage();
  } else if (info.menuItemId === "stop-all") {
    stopAll();
  } else if (info.menuItemId === "dl-link") {
    startDownload(info.linkUrl, tabId);
  } else if (info.menuItemId === "dl-video") {
    startDownload(info.srcUrl || (tab && tab.url), tabId);
  } else if (info.menuItemId === "dl-page") {
    startDownload(info.pageUrl, tabId);
  }
});

// すべてのタブのダウンロードを停止（右クリックメニュー用）
async function stopAll() {
  const jobs = await activeJobs();
  if (!jobs.length) {
    notify("nojob", "ゆるダウンローダー", "進行中のダウンロードはありません。");
    return;
  }
  let graceful = false;
  for (const j of jobs) {
    try {
      const res = await fetch(`http://127.0.0.1:${j.port}/api/cancel/${j.jobId}`, { method: "POST" });
      const data = await res.json();
      if (data && data.graceful) graceful = true;
    } catch (e) {}
  }
  notify(
    "stopall",
    "ゆるダウンローダー",
    graceful ? "停止を予約しました（再生リストは現在の動画の完了後に停止します）。" : "ダウンロードを停止しました。"
  );
}

// Service Worker が再起動したとき、進行中のジョブを引き継ぐ
async function resumeJobs() {
  try {
    const all = await chrome.storage.session.get(null);
    for (const [key, val] of Object.entries(all)) {
      if (key.startsWith("job:") && val && val.port) {
        pollJob(val.tabId, key.slice(4), val.port);
      }
    }
  } catch (e) {}
}
resumeJobs();
