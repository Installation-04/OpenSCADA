@echo off
rem OpenSCADA command line (same settings as the Windows service).
rem   openscada validate "%ProgramData%\OpenSCADA\project"
rem   openscada user add "%ProgramData%\OpenSCADA\project" admin --role admin
set "NODE_ENV=production"
if not defined OPENSCADA_DATA_DIR set "OPENSCADA_DATA_DIR=%ProgramData%\OpenSCADA\data"
if not defined OPENSCADA_WEB_ROOT set "OPENSCADA_WEB_ROOT=%~dp0app\web"
"%~dp0node\node.exe" "%~dp0app\dist\bin.js" %*
exit /b %ERRORLEVEL%
