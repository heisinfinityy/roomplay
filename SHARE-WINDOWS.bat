@echo off
title ROOMPLAY with public link
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto nonode
node -e "const [a,b]=process.versions.node.split(String.fromCharCode(46)).map(Number);process.exit(a>22||a===22&&b>=13?0:1)"
if errorlevel 1 goto nonode
node --disable-warning=ExperimentalWarning dist\server\index.js --share
pause
exit /b
:nonode
echo ROOMPLAY needs Node.js version 22.13 or newer.
echo Download the LTS version from https://nodejs.org , install it, then open this file again.
pause
