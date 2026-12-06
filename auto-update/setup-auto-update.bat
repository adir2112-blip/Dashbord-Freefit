@echo off
chcp 65001 >nul
rem One-time setup per computer: creates a hidden scheduled task that pulls updates from GitHub every 10 minutes.
rem The Chrome extensions detect the new version on disk and reload themselves.

schtasks /Create /F /TN "FreeFit Auto Update" /SC MINUTE /MO 10 /TR "wscript.exe //B \"%~dp0pull.vbs\""
if errorlevel 1 (
  echo.
  echo Setup FAILED - send a screenshot of this window.
  pause
  exit /b 1
)

echo Pulling the latest version now...
wscript.exe //B "%~dp0pull.vbs"
type "%~dp0update.log"

echo.
echo ============================================================
echo  Done. Updates will now arrive automatically every 10 minutes.
echo.
echo  LAST manual step (only this once):
echo  open chrome://extensions and click Reload on
echo    - FreeFit Seyata + 3CX Sync
echo    - Maof Fireberry + 3CX Sync (if installed)
echo  From now on they will update themselves.
echo ============================================================
pause
