@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title ゆるダウンローダー

echo ==================================================
echo  ゆるダウンローダー を起動します
echo ==================================================
echo.

rem ---------- 1. Python を探す ----------
set "PYEXE="
for /f "delims=" %%i in ('py -3 -c "import sys;print(sys.executable)" 2^>nul') do set "PYEXE=%%i"
if not defined PYEXE for /f "delims=" %%i in ('python -c "import sys;print(sys.executable)" 2^>nul') do set "PYEXE=%%i"
if not defined PYEXE if exist "%LOCALAPPDATA%\Programs\Python\Python313\python.exe" set "PYEXE=%LOCALAPPDATA%\Programs\Python\Python313\python.exe"
if not defined PYEXE if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" set "PYEXE=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
if not defined PYEXE if exist "%LOCALAPPDATA%\Programs\Python\Python311\python.exe" set "PYEXE=%LOCALAPPDATA%\Programs\Python\Python311\python.exe"

if not defined PYEXE (
    echo [1/3] Python が見つからないので、自動でインストールを試みます...
    where winget >nul 2>nul
    if not errorlevel 1 (
        winget install -e --id Python.Python.3.13 --scope user --silent --accept-package-agreements --accept-source-agreements
    )
    for /f "delims=" %%i in ('py -3 -c "import sys;print(sys.executable)" 2^>nul') do set "PYEXE=%%i"
    if not defined PYEXE if exist "%LOCALAPPDATA%\Programs\Python\Python313\python.exe" set "PYEXE=%LOCALAPPDATA%\Programs\Python\Python313\python.exe"
)

if not defined PYEXE (
    echo.
    echo Python を自動でインストールできませんでした。
    echo 開いたページから Python をインストールし、
    echo 最初の画面の「Add python.exe to PATH」にチェックを入れてから、
    echo もう一度 start.bat をダブルクリックしてください。
    start "" "https://www.python.org/downloads/windows/"
    echo.
    pause
    exit /b 1
)

rem ---------- 2. 仮想環境とライブラリ ----------
if not exist "venv\Scripts\python.exe" (
    echo [2/3] 初回セットアップ中です（1分ほどかかります）...
    "%PYEXE%" -m venv venv
    if errorlevel 1 (
        echo セットアップに失敗しました。
        pause
        exit /b 1
    )
)

"venv\Scripts\python.exe" -c "import flask" >nul 2>nul
if errorlevel 1 (
    echo 必要なライブラリをインストールしています...
    "venv\Scripts\python.exe" -m pip install --disable-pip-version-check -q -r requirements.txt
    if errorlevel 1 (
        echo ライブラリのインストールに失敗しました。ネット接続を確認してください。
        pause
        exit /b 1
    )
)

rem ---------- 3. 起動 ----------
echo [3/3] 起動しています... ブラウザが自動で開きます
echo.
"venv\Scripts\python.exe" app.py
if errorlevel 1 (
    echo.
    echo アプリがエラーで終了しました。上のメッセージを確認してください。
    pause
)
