const DEFAULTS = {
  mode: "video",
  quality: "best",
  playlist: false,
  thumbnail: false,
  subtitles: false,
  sub_langs: "ja,en",
};
const PORTS = [5000, 5001, 5002, 5003, 5004, 5005, 5006, 5007, 5008, 5009];

const $ = (id) => document.getElementById(id);

async function load() {
  const { settings } = await chrome.storage.sync.get("settings");
  const s = { ...DEFAULTS, ...(settings || {}) };
  $("mode").value = s.mode;
  $("quality").value = s.quality;
  $("playlist").checked = !!s.playlist;
  $("thumbnail").checked = !!s.thumbnail;
  $("subtitles").checked = !!s.subtitles;
  $("sub_langs").value = s.sub_langs || "ja,en";
}

$("save").addEventListener("click", async () => {
  const settings = {
    mode: $("mode").value,
    quality: $("quality").value,
    playlist: $("playlist").checked,
    thumbnail: $("thumbnail").checked,
    subtitles: $("subtitles").checked,
    sub_langs: $("sub_langs").value.trim() || "ja,en",
  };
  await chrome.storage.sync.set({ settings });
  $("msg").textContent = "保存しました ✓";
  setTimeout(() => ($("msg").textContent = ""), 2000);
});

async function testConnection() {
  const el = $("serverStatus");
  el.className = "status";
  el.textContent = "接続を確認しています...";
  for (const port of PORTS) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/ping`, {
        cache: "no-store",
        signal: AbortSignal.timeout(1200),
      });
      const data = await res.json();
      if (data && data.app === "yt-dlp-gui") {
        el.className = "status ok";
        el.textContent = `✅ アプリに接続できました（ポート ${port}）`;
        return;
      }
    } catch (e) {}
  }
  el.className = "status ng";
  el.textContent = "⚠️ アプリが見つかりません。yt-dlp-gui フォルダの start.bat をダブルクリックして起動してください。";
}

$("test").addEventListener("click", testConnection);
load();
