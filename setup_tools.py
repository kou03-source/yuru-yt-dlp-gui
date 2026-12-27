# -*- coding: utf-8 -*-
"""
yt-dlp.exe と ffmpeg を自動でダウンロードして tools/ フォルダに配置します。
単体でも実行できます:  python setup_tools.py
"""
import json
import platform
import re
import shutil
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
TOOLS_DIR = APP_DIR / "tools"
FFMPEG_BIN_DIR = TOOLS_DIR / "ffmpeg" / "bin"

YTDLP_DL_BASE = "https://github.com/yt-dlp/yt-dlp/releases/latest/download"
FFMPEG_RELEASES_API = "https://api.github.com/repos/FFmpeg-Builds/FFmpeg-Builds/releases/latest"
FFMPEG_FALLBACK_URL = (
    "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/latest/"
    "ffmpeg-n8.1-latest-win{arch}-gpl-8.1.zip"
)


def is_arm64():
    return platform.machine().lower() in ("arm64", "aarch64")


def _download(url, dest, label):
    req = urllib.request.Request(url, headers={"User-Agent": "yt-dlp-gui-setup"})
    with urllib.request.urlopen(req, timeout=120) as r, open(dest, "wb") as f:
        total = int(r.headers.get("Content-Length") or 0)
        got = 0
        last = -1
        while True:
            chunk = r.read(1024 * 256)
            if not chunk:
                break
            f.write(chunk)
            got += len(chunk)
            if total:
                pct = got * 100 // total
                if pct != last and pct // 5 != last // 5:
                    print(f"  {label} をダウンロード中... {pct}%")
                    last = pct
    print(f"  {label} のダウンロード完了")


def ytdlp_target():
    return TOOLS_DIR / "yt-dlp.exe"


def ffmpeg_exe():
    return FFMPEG_BIN_DIR / ("ffmpeg.exe" if sys.platform == "win32" else "ffmpeg")


def has_ytdlp():
    return ytdlp_target().exists()


def has_ffmpeg():
    return ffmpeg_exe().exists()


def install_ytdlp():
    TOOLS_DIR.mkdir(parents=True, exist_ok=True)
    asset = "yt-dlp_arm64.exe" if is_arm64() else "yt-dlp.exe"
    url = f"{YTDLP_DL_BASE}/{asset}"
    dest = ytdlp_target()
    tmp = dest.with_suffix(".tmp")
    print("yt-dlp を取得しています...")
    _download(url, tmp, "yt-dlp")
    tmp.replace(dest)
    return dest


def _ffmpeg_url():
    arch = "winarm64" if is_arm64() else "win64"
    try:
        req = urllib.request.Request(FFMPEG_RELEASES_API, headers={"User-Agent": "yt-dlp-gui-setup"})
        with urllib.request.urlopen(req, timeout=30) as r:
            data = json.load(r)
        pat = re.compile(rf"^ffmpeg-n(\d+(?:\.\d+)*)-latest-{arch}-gpl-\1\.zip$")
        candidates = []
        for a in data.get("assets", []):
            m = pat.match(a["name"])
            if m:
                candidates.append((tuple(int(x) for x in m.group(1).split(".")), a["browser_download_url"]))
        if candidates:
            candidates.sort()
            return candidates[-1][1]
    except Exception:
        pass
    return FFMPEG_FALLBACK_URL.format(arch=arch)


def install_ffmpeg():
    FFMPEG_BIN_DIR.mkdir(parents=True, exist_ok=True)
    url = _ffmpeg_url()
    print("ffmpeg を取得しています（100MB前後あるので少し時間がかかります）...")
    with tempfile.TemporaryDirectory() as tmpdir:
        zip_path = Path(tmpdir) / "ffmpeg.zip"
        _download(url, zip_path, "ffmpeg")
        with zipfile.ZipFile(zip_path) as z:
            for name in z.namelist():
                base = name.rsplit("/", 1)[-1].lower()
                if base in ("ffmpeg.exe", "ffprobe.exe"):
                    with z.open(name) as src, open(FFMPEG_BIN_DIR / base, "wb") as dst:
                        shutil.copyfileobj(src, dst)
    return FFMPEG_BIN_DIR


def ensure_tools(log=print, quiet=False):
    """足りないツールだけを導入する。戻り値は (ytdlp_ok, ffmpeg_ok)。"""
    def say(msg):
        if not quiet:
            log(msg)

    yt_ok = has_ytdlp()
    ff_ok = has_ffmpeg()
    if yt_ok and ff_ok:
        return True, True
    try:
        if not yt_ok:
            install_ytdlp()
            yt_ok = has_ytdlp()
        if not ff_ok:
            install_ffmpeg()
            ff_ok = has_ffmpeg()
    except Exception as e:
        say(f"ツールの自動取得に失敗しました: {e}")
    if yt_ok and ff_ok:
        say("必要なツールの準備ができました。")
    else:
        say("一部のツールを取得できませんでした。ネット接続を確認して再起動してください。")
    return has_ytdlp(), has_ffmpeg()


if __name__ == "__main__":
    ok1, ok2 = ensure_tools()
    print(f"yt-dlp: {'OK' if ok1 else 'NG'} ({ytdlp_target()})")
    print(f"ffmpeg: {'OK' if ok2 else 'NG'} ({FFMPEG_BIN_DIR})")
    sys.exit(0 if (ok1 and ok2) else 1)
