@echo off
rem Photo AI surum dosyalarini uretir: dist\PhotoAI ve release\PhotoAI-Setup-<surum>.exe, SHA256SUMS.txt.
rem Cift tiklayin ya da terminalden calistirin. Gerekenler: Python 3.11+, Node.js 20+,
rem kurulum adimi icin Inno Setup 6.6+ (winget install JRSoftware.InnoSetup).
setlocal
title Photo AI build
chcp 65001 >nul
cd /d "%~dp0.."
where python >nul 2>nul
if errorlevel 1 (
    echo Python bulunamadi. python.org'dan Python 3.11+ kurup "Add to PATH" secin.
    set "RC=1"
    goto :end
)
python packaging\build_release.py %*
set "RC=%errorlevel%"
:end
echo %cmdcmdline% | find /i "%~nx0" >nul && pause
exit /b %RC%
