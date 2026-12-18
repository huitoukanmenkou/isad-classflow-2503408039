@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo  ClassFlow 课堂码刷新
echo  仓库：%~dp0
echo ============================================
echo.
if not "%~1"=="" goto runcode
set "CODE="
set /p CODE=请输入今天的课堂口令（6位以上，记在脑子里）: 
if "%CODE%"=="" goto empty
goto run
:runcode
set "CODE=%~1"
:run
echo.
node scripts/setup-classroom.mjs --room ISAD --code "%CODE%" --minutes 30
if errorlevel 1 goto fail
echo.
echo [成功] 出现「有效期至」即为生成成功，30 分钟内有效。
echo 如需同步到 GitHub：git add data/ISAD/classroom.json ^&^& git commit -m "chore: 刷新课堂码" ^&^& git push
goto end
:empty
echo [错误] 口令为空，已退出。
goto end
:fail
echo [失败] 请检查上面的报错，常见原因：未安装 Node，或当前目录不是仓库根目录。
:end
echo.
pause
exit /b
