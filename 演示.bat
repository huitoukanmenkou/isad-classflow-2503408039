@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo  ClassFlow demo launcher
echo  Repo: %~dp0
echo  URL : http://127.0.0.1:8000/classflow/index.html
echo ============================================

netstat -ano | findstr ":8000" | findstr "LISTENING" >nul
if %errorlevel%==0 goto :openonly

echo [info] starting local http server on 8000 ...
start "" cmd /c "timeout /t 2 >nul & start http://127.0.0.1:8000/classflow/index.html"
python -m http.server 8000
echo [info] server stopped.
pause >nul
exit /b

:openonly
echo [info] port 8000 already in use, just opening the page.
start http://127.0.0.1:8000/classflow/index.html
timeout /t 2 >nul
exit /b
