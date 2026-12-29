@echo off
setlocal
REM WhisperX Desktop - start script (Windows)
REM Creates missing prerequisites (.venv, Electron runtime) if needed,
REM then launches the app detached so this window can close.
cd /d "%~dp0"

REM --- 1. Python venv used by the app to run WhisperX ---
if exist ".venv\Scripts\python.exe" goto deps
echo [start] .venv not found - running "uv sync" ...
where uv >nul 2>nul || (
  echo [start] ERROR: uv not found on PATH and .venv is missing.
  echo [start] Install uv ^(https://docs.astral.sh/uv/^) or create .venv manually, then retry.
  pause
  exit /b 1
)
uv sync --extra fast || (
  echo [start] ERROR: uv sync --extra fast failed.
  pause
  exit /b 1
)
if not exist ".venv\Scripts\python.exe" (
  echo [start] ERROR: .venv\Scripts\python.exe still missing after uv sync.
  pause
  exit /b 1
)

:deps
REM --- 2. Electron runtime (electron/node_modules) ---
if exist "electron\node_modules\electron\dist\electron.exe" goto launch
echo [start] Electron runtime missing - running "npm install" ...
where npm >nul 2>nul || (
  echo [start] ERROR: npm not found on PATH. Install Node.js ^(>= 22.12^) first.
  pause
  exit /b 1
)
pushd electron
call npm install
popd
if errorlevel 1 (
  echo [start] ERROR: npm install failed.
  pause
  exit /b 1
)

:launch
REM --- 3. Launch the app detached (no console window kept open) ---
set "ELECTRON_EXE=%~dp0electron\node_modules\electron\dist\electron.exe"
start "WhisperX Desktop" /D "%~dp0electron" "%ELECTRON_EXE%" .
if errorlevel 1 (
  echo [start] ERROR: failed to launch Electron.
  pause
  exit /b 1
)
echo [start] WhisperX Desktop launched.
exit /b 0
