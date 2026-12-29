@echo off
setlocal
REM WhisperX Desktop - stop script (Windows)
REM Force-stops every process whose executable lives inside this project
REM folder (the Electron app and any WhisperX Python child processes).
REM Other applications are never touched.
cd /d "%~dp0"
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "WHISPERX_ROOT=%ROOT%"

powershell -NoProfile -ExecutionPolicy Bypass -Command "$root=$env:WHISPERX_ROOT; $procs=@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.ToLower().StartsWith(($root+'\').ToLower()) }); if($procs.Count -eq 0){ Write-Host '[stop] WhisperX is not running.'; exit 0 }; foreach($p in $procs){ Write-Host ('[stop] stopping PID ' + $p.ProcessId + '  ' + $p.Name); Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }; Start-Sleep -Milliseconds 500; $left=@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.ToLower().StartsWith(($root+'\').ToLower()) }); if($left.Count -gt 0){ Write-Host ('[stop] WARNING: ' + $left.Count + ' process(es) could not be stopped (access denied?).') } else { Write-Host '[stop] all WhisperX processes stopped.' }"

endlocal
exit /b 0
