@echo off
setlocal
title DevMate Setup

rem Always run setup from this script's own folder, even when launched elsewhere.
pushd "%~dp0"
if errorlevel 1 (
  echo ERROR: Could not open the DevMate setup folder.
  pause
  exit /b 1
)

echo DevMate - Windows Setup
echo This installs dependencies only inside this DevMate folder.
echo It does not require Administrator rights or change other projects.

where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js is not installed or not available on PATH.
  echo Supported: 20.19+, 22.13+, or 24+.
  pause
  exit /b 1
)
where npm >nul 2>nul
if errorlevel 1 (
  echo ERROR: npm is not available on PATH.
  pause
  exit /b 1
)
node -e "const [a,b]=process.versions.node.split('.').map(Number);const ok=(a===20&&b>=19)||(a===22&&b>=13)||a>=24;console.log('Detected Node.js '+process.version);if(!ok){console.error('Supported: 20.19+, 22.13+, or 24+.');process.exit(1)}"
if errorlevel 1 (
  pause
  exit /b 1
)
if not exist package.json (
  echo ERROR: package.json not found. Extract the complete ZIP and run this from the DevMate folder.
  pause
  exit /b 1
)
if not exist package-lock.json (
  echo ERROR: package-lock.json not found. Setup stopped.
  pause
  exit /b 1
)
echo Installing locked dependencies in this folder...
call npm ci
if errorlevel 1 (
  echo Setup failed. Review the npm error above.
  pause
  exit /b 1
)
echo Setup completed. Run start-devmate.cmd to launch DevMate.
popd
pause
exit /b 0
