@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "NERDLINE_NODE="
for %%I in (node.exe) do call :check_node "%%~$PATH:I"
if not defined NERDLINE_NODE (
  >&2 echo nerdline: Node.js not found on PATH.
  >&2 echo Install Node.js LTS with: winget install OpenJS.NodeJS.LTS
  exit /b 1
)
set "NERDLINE_ENTRY=%~dp0nerdline.mjs"
if not exist "%NERDLINE_ENTRY%" set "NERDLINE_ENTRY=%~dp0..\dist\cli.mjs"
if not exist "%NERDLINE_ENTRY%" (
  >&2 echo nerdline: missing nerdline.mjs beside nerdline.cmd.
  exit /b 1
)
"%NERDLINE_NODE%" "%NERDLINE_ENTRY%" %*
exit /b %ERRORLEVEL%

:check_node
if "%~1"=="" exit /b 0
set "CAND=%~f1"
set "CAND_DIR=%~dp1"
if "%CAND_DIR:~-1%"=="\" set "CAND_DIR=%CAND_DIR:~0,-1%"
if /I "%CAND_DIR%"=="%CD%" exit /b 0
if /I not "%CAND:\System32\=%"=="%CAND%" exit /b 0
if /I not "%CAND:\WindowsApps\=%"=="%CAND%" exit /b 0
if not defined NERDLINE_NODE set "NERDLINE_NODE=%CAND%"
exit /b 0
