@echo off
rem Opens the local admin panel in the browser.
cd /d "%~dp0"
start "" http://127.0.0.1:8787
node admin_server.js
pause
