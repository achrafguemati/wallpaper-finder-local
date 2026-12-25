@echo off
setlocal EnableExtensions
title Wallpaper Finder Local - Patch Wallpaper Engine
cd /d "%~dp0"

if not exist "%~dp0we-inject\install.ps1" (
  echo [ERROR] we-inject\install.ps1 was not found next to this file.
  echo Extract the whole ZIP, then run this file from the extracted folder.
  goto :failed
)

set "WE_ROOT="
call :check "%~dp0.."
if defined WE_ROOT goto :apply

for %%R in (
  "%ProgramFiles(x86)%\Steam\steamapps\common\wallpaper_engine"
  "%ProgramFiles%\Steam\steamapps\common\wallpaper_engine"
  "C:\Steam\steamapps\common\wallpaper_engine"
  "C:\SteamLibrary\steamapps\common\wallpaper_engine"
  "D:\Steam\steamapps\common\wallpaper_engine"
  "D:\SteamLibrary\steamapps\common\wallpaper_engine"
  "E:\Steam\steamapps\common\wallpaper_engine"
  "E:\SteamLibrary\steamapps\common\wallpaper_engine"
) do (
  call :check "%%~R"
  if defined WE_ROOT goto :apply
)

echo.
echo Wallpaper Engine was not found automatically.
echo In Steam: Library ^> Wallpaper Engine ^> right-click ^> Manage ^> Browse local files.
echo Paste that folder below, for example:
echo   C:\Program Files (x86)\Steam\steamapps\common\wallpaper_engine
echo.
set /p "WE_ROOT=Wallpaper Engine folder: "
if not defined WE_ROOT goto :failed
set "WE_ROOT=%WE_ROOT:"=%"
call :check "%WE_ROOT%"
if not defined WE_ROOT goto :failed

:apply
echo.
echo Patching Wallpaper Engine in:
echo   %WE_ROOT%
echo.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0we-inject\install.ps1" -WeRoot "%WE_ROOT%"
if errorlevel 1 goto :failed
echo.
echo Done. Restart Wallpaper Engine, then open the Discover tab.
echo The wallpaper helper now starts and stops automatically with Wallpaper Engine.
echo To undo, run unpatch-wallpaper-engine.bat.
echo.
pause
exit /b 0

:check
if exist "%~1\ui\dist\index.html" set "WE_ROOT=%~f1"
exit /b 0

:failed
echo.
echo Patch failed. The folder must contain ui\dist\index.html.
echo If Wallpaper Engine is installed in Program Files, right-click this file,
echo choose "Run as administrator", then try again.
echo.
pause
exit /b 1
