@echo off
cd /d "%~dp0"
set "MEETING_ASSISTANT_NODE=node"
where.exe node >nul 2>&1
if errorlevel 1 (
  for /d %%D in ("%USERPROFILE%\nodejs\node-v*-win-*") do if exist "%%~fD\node.exe" set "MEETING_ASSISTANT_NODE=%%~fD\node.exe"
)
"%MEETING_ASSISTANT_NODE%" --use-system-ca server.mjs --open
if errorlevel 1 pause
