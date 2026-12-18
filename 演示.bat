@echo off
cd /d "%~dp0"
echo ============================================
echo  ClassFlow demo launcher
echo  dir: %CD%
echo ============================================
echo.
netstat -ano | findstr ":8000" | findstr "LISTENING" >nul
if %errorlevel%==0 goto openonly
echo [info] starting http server on 8000 ...
start "" cmd /c "timeout /t 2 >nul & start http://127.0.0.1:8000/classflow/index.html"
python -m http.server 8000
echo [info] server stopped.
pause
exit /b
:openonly
echo [info] port 8000 already in use, opening page only.
start http://127.0.0.1:8000/classflow/index.html
timeout /t 2 >nul
exit /b
