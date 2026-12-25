param(
    [int]$PollMs = 500
)

$ErrorActionPreference = 'SilentlyContinue'
$root  = Split-Path -Parent $MyInvocation.MyCommand.Path
$serve = Join-Path $root 'serve.ps1'
$api   = 'http://localhost:17890'

if (-not (Test-Path -LiteralPath $serve)) { exit 1 }

$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\WallpaperFinderHelperWatch', [ref]$createdNew)
if (-not $createdNew) { exit 0 }

Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class WfWatchNative {
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
}
"@

$psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path -LiteralPath $psExe)) { $psExe = 'powershell.exe' }

$watchLog = $env:WF_WATCH_LOG
function Write-WatchLog([string]$message) {
    if (-not $watchLog) { return }
    try {
        Add-Content -LiteralPath $watchLog -Value ((Get-Date -Format 'HH:mm:ss.fff') + ' ' + $message) -Encoding UTF8
    } catch { }
}

function Test-HelperOnline {
    try {
        $req = [System.Net.WebRequest]::Create($api + '/api/status')
        $req.Proxy = $null
        $req.Timeout = 500
        $resp = $req.GetResponse()
        $resp.Close()
        return $true
    } catch { return $false }
}

function Send-HelperQuit {
    try {
        $req = [System.Net.HttpWebRequest]::Create($api + '/api/quit')
        $req.Method = 'POST'
        $req.ContentLength = 0
        $req.Proxy = $null
        $req.Timeout = 800
        $resp = $req.GetResponse()
        $resp.Close()
    } catch { }
}

function Test-WeVisible {
    foreach ($p in @(Get-Process -Name wallpaperui -ErrorAction SilentlyContinue)) {
        $h = $p.MainWindowHandle
        if ($h -eq [IntPtr]::Zero) { continue }
        if ([WfWatchNative]::IsWindowVisible($h) -and -not [WfWatchNative]::IsIconic($h)) { return $true }
    }
    return $false
}

function Test-OtherHelperProcess {
    try {
        $others = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue | Where-Object {
            $_.ProcessId -ne $PID -and $_.CommandLine -and ($_.CommandLine -match 'serve\.ps1')
        })
        return ($others.Count -gt 0)
    } catch { return $false }
}

$helper = $null
$lastStart = [DateTime]::MinValue
$lastAwake = $null

try {
    while ($true) {
        $awake = Test-WeVisible
        if ($lastAwake -ne $awake) {
            Write-WatchLog ('wallpaper engine visible=' + $awake)
            $lastAwake = $awake
        }

        if ($helper) {
            $helper.Refresh()
            if ($helper.HasExited) {
                Write-WatchLog 'helper child exited'
                $helper = $null
            }
        }

        if ($awake) {
            if (-not $helper) {
                if (Test-HelperOnline) {
                    # Already running (manual start or another helper): leave it alone.
                }
                elseif (-not (Test-OtherHelperProcess)) {
                    if (((Get-Date) - $lastStart).TotalSeconds -ge 3) {
                        $lastStart = Get-Date
                        $helper = Start-Process -FilePath $psExe -ArgumentList "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$serve`" -NoBrowser" -WorkingDirectory $root -WindowStyle Hidden -PassThru
                        Write-WatchLog ('started helper pid=' + $(if ($helper) { $helper.Id } else { 'failed' }))
                    }
                }
            }
        }
        else {
            if ($helper) {
                Write-WatchLog ('stopping helper pid=' + $helper.Id)
                Send-HelperQuit
                $exited = $false
                for ($i = 0; $i -lt 8; $i++) {
                    Start-Sleep -Milliseconds 250
                    $helper.Refresh()
                    if ($helper.HasExited) { $exited = $true; break }
                }
                if (-not $exited) {
                    try { Stop-Process -Id $helper.Id -Force -ErrorAction SilentlyContinue } catch { }
                }
                $helper = $null
            }
        }

        Start-Sleep -Milliseconds $PollMs
    }
}
finally {
    if ($helper) {
        try {
            $helper.Refresh()
            if (-not $helper.HasExited) { Send-HelperQuit }
        } catch { }
    }
    try { $mutex.ReleaseMutex() } catch { }
    try { $mutex.Dispose() } catch { }
}
