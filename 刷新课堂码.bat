@echo off
cd /d "%~dp0"
echo ============================================
echo  ClassFlow classroom-code refresher
echo  dir: %CD%
echo ============================================
echo.
if not "%~1"=="" goto runcode
set "CODE="
set /p CODE=Enter today classroom code (>=6 chars, keep it in your head): 
if "%CODE%"=="" goto empty
goto run
:runcode
set "CODE=%~1"
:run
echo.
node scripts/setup-classroom.mjs --room ISAD --code "%CODE%" --minutes 30
if errorlevel 1 goto fail
echo.
echo [OK] see "expires" line above. valid for 30 minutes.
goto end
:empty
echo [ERROR] empty code, exit.
goto end
:fail
echo [FAIL] check the error above. Node installed? right folder?
:end
echo.
pause
exit /b
