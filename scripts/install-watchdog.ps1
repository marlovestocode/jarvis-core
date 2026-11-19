# Registers the jarvis watchdog (scripts\jarvis-watchdog.js) as a Windows scheduled task that runs every 5 minutes while you are signed in.
# Run it yourself, once:   powershell -ExecutionPolicy Bypass -File scripts\install-watchdog.ps1
# Remove it with:          Unregister-ScheduledTask -TaskName "JARVIS Watchdog" -Confirm:$false
# To stop it restarting jarvis while you quit on purpose: create %APPDATA%\jarvis-core\watchdog.pause (delete it to resume).
$ErrorActionPreference = 'Stop'
$node = (Get-Command node.exe).Source
$script = Join-Path $PSScriptRoot 'jarvis-watchdog.js'
$action = New-ScheduledTaskAction -Execute $node -Argument "`"$script`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 2)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive
Register-ScheduledTask -TaskName 'JARVIS Watchdog' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Starts JARVIS AI Core again if jarvis is not running. See scripts\jarvis-watchdog.js.' -Force | Out-Null
Write-Host "Registered 'JARVIS Watchdog' (every 5 minutes). Log: $env:APPDATA\jarvis-core\watchdog.log"
