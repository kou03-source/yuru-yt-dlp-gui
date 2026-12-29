# -*- coding: utf-8 -*-
"""
yt-dlp かんたんダウンローダー (ローカルGUI)
Flask + yt-dlp.exe をラップしたシンプルなWebアプリ
"""
import os
import re
import sys
import json
import uuid
import shutil
import signal
import socket
import threading
import subprocess
import webbrowser
from pathlib import Path

from flask import Flask, request, jsonify, render_template

import setup_tools

APP_DIR = Path(__file__).resolve().parent
CONFIG_PATH = APP_DIR / "config.json"
TOOLS_DIR = APP_DIR / "tools"

app = Flask(__name__)

# ---------------------------------------------------------------------------
# 設定管理
# ---------------------------------------------------------------------------

def default_download_dir():
    home = Path(os.environ.get("USERPROFILE") or Path.home())
    candidate = home / "Downloads" / "yt-dlp"
    return str(candidate)


def find_ytdlp():
    # 1) 同じフォルダ / tools フォルダにある場合
    for base in (APP_DIR, TOOLS_DIR):
        for name in ("yt-dlp.exe", "yt-dlp"):
            p = base / name
            if p.exists():
                return str(p)
    # 2) PATHが通っている場合
    for name in ("yt-dlp.exe", "yt-dlp"):
        found = shutil.which(name)
        if found:
            return found
    return ""


def find_ffmpeg():
    # 1) 同じフォルダ / tools フォルダにある場合
    for base in (TOOLS_DIR / "ffmpeg" / "bin", APP_DIR / "ffmpeg" / "bin"):
        if (base / "ffmpeg.exe").exists() or (base / "ffmpeg").exists():
            return str(base)
    # 2) PATHが通っている場合
    found = shutil.which("ffmpeg")
    if found:
        return str(Path(found).parent)
    return ""


def load_config():
    if CONFIG_PATH.exists():
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                cfg = json.load(f)
        except Exception:
            cfg = {}
    else:
        cfg = {}

    # 保存されたパスが存在しない場合（別PCからコピーした場合など）は再検出する
    if not cfg.get("ytdlp_path") or not Path(cfg["ytdlp_path"]).exists():
        cfg["ytdlp_path"] = find_ytdlp()
    if not cfg.get("ffmpeg_path") or not Path(cfg["ffmpeg_path"]).exists():
        cfg["ffmpeg_path"] = find_ffmpeg()
    if not cfg.get("output_dir"):
        cfg["output_dir"] = default_download_dir()
    save_config(cfg)
    return cfg


def save_config(cfg):
    with open(CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)


config_lock = threading.Lock()
CONFIG = load_config()

# ---------------------------------------------------------------------------
# ジョブ管理 (ダウンロードの進捗をメモリ上で保持)
# ---------------------------------------------------------------------------

jobs = {}
jobs_lock = threading.Lock()

PROGRESS_RE = re.compile(
    r"\[download\]\s+(?P<percent>[\d.]+)%"
    r"(?:\s+of\s+~?\s*(?P<size>\S+))?"
    r"(?:\s+at\s+(?P<speed>\S+))?"
    r"(?:\s+ETA\s+(?P<eta>\S+))?"
)

DEST_RE = re.compile(r"\[download\]\s+Destination:\s+(?P<path>.+)")
ALREADY_RE = re.compile(r"has already been downloaded")
MERGE_RE = re.compile(r"\[Merger\]|Merging formats into")
EXTRACT_AUDIO_RE = re.compile(r"\[ExtractAudio\]|Destination:.*\.mp3")
PLAYLIST_ITEM_RE = re.compile(r"\[download\]\s+Downloading item\s+(?P<num>\d+)\s+of\s+(?P<total>\d+)")
REMUX_RE = re.compile(r"\[VideoRemuxer\]|Remuxing video")


def new_job():
    job_id = uuid.uuid4().hex
    job = {
        "id": job_id,
        "status": "running",  # running / done / error / canceled
        "percent": 0.0,
        "speed": "",
        "eta": "",
        "stage": "準備中...",
        "filename": "",
        "log": [],
        "process": None,
        "output_dir": "",
        "playlist": False,
        "cancel_requested": False,
    }
    with jobs_lock:
        jobs[job_id] = job
    return job


def append_log(job, line):
    job["log"].append(line)
    if len(job["log"]) > 400:
        job["log"] = job["log"][-400:]


def build_command(cfg, opts):
    exe = cfg["ytdlp_path"]
    if not exe:
        raise RuntimeError("yt-dlp.exe のパスが設定されていません。設定から指定してください。")

    cmd = [exe]

    if cfg.get("ffmpeg_path"):
        cmd += ["--ffmpeg-location", cfg["ffmpeg_path"]]

    cmd += ["--newline", "--no-warnings", "--no-mtime"]

    mode = opts.get("mode", "video")

    if mode == "audio":
        cmd += ["-f", "ba/b", "-x", "--audio-format", opts.get("audio_format", "mp3")]
    else:
        quality = opts.get("quality", "best")
        fmt_map = {
            "best": "bv*+ba/b",
            "2160": "bv*[height<=2160]+ba/b[height<=2160]/b[height<=2160]",
            "1440": "bv*[height<=1440]+ba/b[height<=1440]/b[height<=1440]",
            "1080": "bv*[height<=1080]+ba/b[height<=1080]/b[height<=1080]",
            "720": "bv*[height<=720]+ba/b[height<=720]/b[height<=720]",
            "480": "bv*[height<=480]+ba/b[height<=480]/b[height<=480]",
            "360": "bv*[height<=360]+ba/b[height<=360]/b[height<=360]",
        }
        cmd += ["-f", fmt_map.get(quality, fmt_map["best"])]
        cmd += ["--merge-output-format", "mp4", "--remux-video", "mp4"]

    if opts.get("subtitles"):
        langs = opts.get("sub_langs") or "ja,en"
        cmd += ["--write-subs", "--write-auto-subs", "--sub-langs", langs]
        if mode != "audio":
            cmd += ["--embed-subs"]

    if opts.get("playlist"):
        cmd += ["--yes-playlist"]
    else:
        cmd += ["--no-playlist"]

    if opts.get("thumbnail"):
        cmd += ["--embed-thumbnail"]

    outdir = opts.get("output_dir") or cfg.get("output_dir") or default_download_dir()
    Path(outdir).mkdir(parents=True, exist_ok=True)
    outtmpl = str(Path(outdir) / "%(title).150B [%(id)s].%(ext)s")
    cmd += ["-o", outtmpl]
    cmd += [opts["url"]]
    return cmd, outdir


def run_job(job, cmd, outdir):
    job["output_dir"] = outdir
    append_log(job, "$ " + " ".join(f'"{c}"' if " " in c else c for c in cmd))
    try:
        creationflags = 0
        if os.name == "nt":
            creationflags = subprocess.CREATE_NO_WINDOW
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            creationflags=creationflags,
        )
        job["process"] = proc
    except FileNotFoundError:
        job["status"] = "error"
        append_log(job, "エラー: yt-dlp.exe が見つかりませんでした。設定を確認してください。")
        return
    except Exception as e:
        job["status"] = "error"
        append_log(job, f"エラー: {e}")
        return

    for raw_line in proc.stdout:
        line = raw_line.rstrip("\n")
        if not line:
            continue
        append_log(job, line)

        # 停止要求（プレイリスト）：次の動画に入るタイミングで止める
        if job.get("cancel_requested") and job.get("playlist"):
            pm = PLAYLIST_ITEM_RE.search(line)
            if pm and int(pm.group("num")) > 1:
                job["status"] = "canceled"
                job["stage"] = "停止しました"
                try:
                    proc.terminate()
                except Exception:
                    pass
                break

        m = PROGRESS_RE.search(line)
        if m:
            job["percent"] = float(m.group("percent"))
            job["speed"] = m.group("speed") or job["speed"]
            job["eta"] = m.group("eta") or job["eta"]
            job["stage"] = "ダウンロード中"
            continue

        d = DEST_RE.search(line)
        if d:
            job["filename"] = os.path.basename(d.group("path"))
            continue

        if ALREADY_RE.search(line):
            job["stage"] = "スキップ (既にダウンロード済み)"
            job["percent"] = 100.0
            continue

        if MERGE_RE.search(line):
            job["stage"] = "動画と音声を結合中"
            continue

        if REMUX_RE.search(line):
            job["stage"] = "MP4に変換中"
            continue

        if "[ExtractAudio]" in line:
            job["stage"] = "音声に変換中"
            continue

        if "[SubtitlesConvertor]" in line or "Writing video subtitles" in line:
            job["stage"] = "字幕を処理中"
            continue

    proc.wait()
    if job["status"] == "canceled":
        append_log(job, "キャンセルされました。")
    elif job.get("cancel_requested"):
        # 停止要求があったが、最後の動画は完走した
        job["status"] = "done"
        job["percent"] = 100.0
        job["stage"] = "完了"
        append_log(job, "✅ ダウンロードが完了しました。")
    elif proc.returncode == 0:
        job["status"] = "done"
        job["percent"] = 100.0
        job["stage"] = "完了"
        append_log(job, "✅ ダウンロードが完了しました。")
    else:
        job["status"] = "error"
        job["stage"] = "エラー"
        append_log(job, f"❌ yt-dlp がエラー終了しました (code={proc.returncode})")


# ---------------------------------------------------------------------------
# ルーティング
# ---------------------------------------------------------------------------

@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/ping")
def ping():
    # Chrome拡張機能がこのアプリを見つけるための目印
    return jsonify({"app": "yt-dlp-gui", "ok": True})


@app.route("/api/settings", methods=["GET"])
def get_settings():
    with config_lock:
        cfg = dict(CONFIG)
    cfg["ytdlp_found"] = bool(cfg.get("ytdlp_path")) and Path(cfg["ytdlp_path"]).exists()
    cfg["ffmpeg_found"] = bool(cfg.get("ffmpeg_path")) and Path(cfg["ffmpeg_path"]).exists()
    return jsonify(cfg)


@app.route("/api/settings", methods=["POST"])
def update_settings():
    data = request.get_json(force=True)
    with config_lock:
        for key in ("ytdlp_path", "ffmpeg_path", "output_dir"):
            if key in data and data[key] is not None:
                CONFIG[key] = data[key].strip()
        save_config(CONFIG)
        cfg = dict(CONFIG)
    return jsonify(cfg)


@app.route("/api/choose-folder", methods=["POST"])
def choose_folder():
    try:
        import tkinter as tk
        from tkinter import filedialog

        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        path = filedialog.askdirectory()
        root.destroy()
        if path:
            return jsonify({"path": path})
        return jsonify({"path": None})
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/api/download", methods=["POST"])
def start_download():
    data = request.get_json(force=True)
    url = (data.get("url") or "").strip()
    if not url:
        return jsonify({"error": "URLを入力してください。"}), 400

    with config_lock:
        cfg = dict(CONFIG)

    opts = {
        "url": url,
        "mode": data.get("mode", "video"),
        "quality": data.get("quality", "best"),
        "audio_format": data.get("audio_format", "mp3"),
        "subtitles": bool(data.get("subtitles")),
        "sub_langs": data.get("sub_langs", "ja,en"),
        "playlist": bool(data.get("playlist")),
        "thumbnail": bool(data.get("thumbnail")),
        "output_dir": data.get("output_dir") or cfg.get("output_dir"),
    }

    job = new_job()
    job["playlist"] = opts["playlist"]
    try:
        cmd, outdir = build_command(cfg, opts)
    except RuntimeError as e:
        job["status"] = "error"
        append_log(job, str(e))
        return jsonify({"job_id": job["id"]})

    thread = threading.Thread(target=run_job, args=(job, cmd, outdir), daemon=True)
    thread.start()
    return jsonify({"job_id": job["id"]})


@app.route("/api/status/<job_id>")
def status(job_id):
    with jobs_lock:
        job = jobs.get(job_id)
    if not job:
        return jsonify({"error": "not found"}), 404
    return jsonify({
        "status": job["status"],
        "percent": job["percent"],
        "speed": job["speed"],
        "eta": job["eta"],
        "stage": job["stage"],
        "filename": job["filename"],
        "log": job["log"][-60:],
        "output_dir": job["output_dir"],
        "canceling": bool(job.get("cancel_requested")),
    })


@app.route("/api/cancel/<job_id>", methods=["POST"])
def cancel(job_id):
    with jobs_lock:
        job = jobs.get(job_id)
    if not job:
        return jsonify({"error": "not found"}), 404
    proc = job.get("process")
    job["cancel_requested"] = True

    if job.get("playlist"):
        # プレイリスト：今の動画が終わったら止まる（次の動画には進まない）
        job["stage"] = "現在の動画の完了後に停止します"
        append_log(job, "停止要求を受け付けました（現在の動画が終わり次第停止します）。")
        return jsonify({"ok": True, "graceful": True})

    # 1本だけの動画：すぐ止める
    job["status"] = "canceled"
    job["stage"] = "停止しました"
    if proc and proc.poll() is None:
        try:
            proc.terminate()
        except Exception:
            pass
    return jsonify({"ok": True, "graceful": False})


@app.route("/api/open-folder", methods=["POST"])
def open_folder():
    data = request.get_json(force=True)
    path = data.get("path")
    if not path or not Path(path).exists():
        return jsonify({"error": "フォルダが見つかりません"}), 404
    try:
        if os.name == "nt":
            os.startfile(path)  # noqa
        else:
            subprocess.Popen(["xdg-open", path])
        return jsonify({"ok": True})
    except Exception as e:
        return jsonify({"error": str(e)}), 500


def free_port(start=5000):
    for port in range(start, start + 50):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    return start


if __name__ == "__main__":
    print("=" * 50)
    print(" ゆるダウンローダー を起動しています…")
    print("=" * 50)

    # 初回起動時：yt-dlp / ffmpeg が無ければ自動で取得する
    if not (setup_tools.has_ytdlp() and setup_tools.has_ffmpeg()):
        print("初回セットアップ: 必要なツール（yt-dlp / ffmpeg）を準備しています...")
        setup_tools.ensure_tools()
        with config_lock:
            if not CONFIG.get("ytdlp_path") or not Path(CONFIG["ytdlp_path"]).exists():
                CONFIG["ytdlp_path"] = find_ytdlp()
            if not CONFIG.get("ffmpeg_path") or not Path(CONFIG["ffmpeg_path"]).exists():
                CONFIG["ffmpeg_path"] = find_ffmpeg()
            save_config(CONFIG)

    port = free_port(5000)
    url = f"http://127.0.0.1:{port}"
    print(f" ブラウザで {url} を開いてください")
    print(" 終了するには、この画面を閉じてください")
    print("=" * 50)

    if not os.environ.get("NO_BROWSER"):
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()

    app.run(host="127.0.0.1", port=port, debug=False)
