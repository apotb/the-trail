$ErrorActionPreference = "Stop"
$TaskName = "The Trail Server Host"
$HostScript = Join-Path $PSScriptRoot "host.js"

# Find any host launched by auto-start before removing the task. A host started with npm run host is left alone.
$Processes = Get-CimInstance Win32_Process
$Launchers = @($Processes | Where-Object {
    $_.Name -eq "powershell.exe" -and $_.CommandLine -and
    $_.CommandLine.Contains("-WindowStyle Hidden") -and $_.CommandLine.Contains($HostScript)
})

$Task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($Task) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "Removed '$TaskName'."
} else {
    Write-Host "'$TaskName' is not installed."
}

foreach ($Launcher in $Launchers) {
    $Processes | Where-Object { $_.ParentProcessId -eq $Launcher.ProcessId -and $_.Name -eq "node.exe" } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Stop-Process -Id $Launcher.ProcessId -Force -ErrorAction SilentlyContinue
    Write-Host "Stopped the host started by auto-start."
}

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Write-Error "'$TaskName' could not be removed."
}
