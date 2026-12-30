$ErrorActionPreference = "Stop"
$TaskName = "The Trail Server Host"

$HostDir = $PSScriptRoot
$Root = (Resolve-Path (Join-Path $HostDir "..\..")).Path
$HostScript = Join-Path $HostDir "host.js"
$Config = Join-Path $HostDir "config.json"

if (-not (Test-Path $Config)) {
    Write-Error "Create $Config first. See tools\host\README.md."
}

$Node = (Get-Command node.exe).Source
$User = "$env:USERDOMAIN\$env:USERNAME"

# Launch through a hidden PowerShell window so no console stays open after login.
$Command = "& '$($Node -replace "'", "''")' '$($HostScript -replace "'", "''")'; exit `$LASTEXITCODE"
$Action = New-ScheduledTaskAction -Execute "powershell.exe" `
    -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command `"$Command`"" `
    -WorkingDirectory $Root

$Trigger = New-ScheduledTaskTrigger -AtLogOn -User $User
$Trigger.Delay = "PT15S"

$Principal = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited

$Settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1) `
    -MultipleInstances IgnoreNew `
    -StartWhenAvailable

Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings `
    -Description "Starts The Trail game server, Cloudflare tunnel, and dashboard after login." -Force | Out-Null

Write-Host "Installed '$TaskName'. It will start the next time $User logs in."
Write-Host "To start it now: Start-ScheduledTask -TaskName '$TaskName'"
