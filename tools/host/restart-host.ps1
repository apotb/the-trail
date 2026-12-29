$ErrorActionPreference = "Stop"
$TaskName = "The Trail Server Host"
$HostScript = Join-Path $PSScriptRoot "host.js"
$Config = Join-Path $PSScriptRoot "config.json"

if (-not (Test-Path $Config)) {
    Write-Error "Create $Config first. See tools\host\README.md."
}

$Task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if (-not $Task) {
    Write-Error "'$TaskName' is not installed. Run tools\host\install-autostart.ps1 first."
}

function Get-HostNodeProcesses {
    @(Get-CimInstance Win32_Process | Where-Object {
        $_.Name -eq "node.exe" -and $_.CommandLine -and $_.CommandLine.Contains($HostScript)
    })
}

function Stop-HostTree {
    $Processes = @(Get-CimInstance Win32_Process)
    foreach ($HostProcess in @(Get-HostNodeProcesses)) {
        $Processes | Where-Object { $_.ParentProcessId -eq $HostProcess.ProcessId } |
            ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
        Stop-Process -Id $HostProcess.ProcessId -Force -ErrorAction SilentlyContinue

        $Launcher = $Processes | Where-Object {
            $_.ProcessId -eq $HostProcess.ParentProcessId -and $_.Name -eq "powershell.exe"
        }
        if ($Launcher) {
            Stop-Process -Id $Launcher.ProcessId -Force -ErrorAction SilentlyContinue
        }
    }
}

function Wait-HostState([bool]$ShouldBeRunning, [int]$TimeoutSeconds) {
    $Deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    do {
        $Running = @(Get-HostNodeProcesses).Count -gt 0
        if ($Running -eq $ShouldBeRunning) { return $true }
        Start-Sleep -Milliseconds 400
    } while ((Get-Date) -lt $Deadline)
    return $false
}

Write-Host "Stopping '$TaskName'..."
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Stop-HostTree

if (-not (Wait-HostState $false 15)) {
    Write-Error "The host process did not stop."
}

Write-Host "Starting '$TaskName'..."
Start-ScheduledTask -TaskName $TaskName

if (-not (Wait-HostState $true 30)) {
    Write-Error "The host did not start. Check Task Scheduler and server\logs\host.log."
}

Write-Host "Restarted '$TaskName'."
