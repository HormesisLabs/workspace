@echo off
rem hormesis-link for Windows OpenSSH (529): the forced command of a Workspace link.
rem Runs the shipped hormesis-link.mjs with the app's own Electron as Node, as VS Code's code.cmd does.
setlocal
set ELECTRON_RUN_AS_NODE=1
"%~dp0..\..\Hormesis Workspace.exe" "%~dp0hormesis-link.mjs" %*
