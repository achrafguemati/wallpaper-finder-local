param(
    [switch]$Uninstall,
    [string]$WeRoot = ''
)

$ErrorActionPreference = 'Stop'

$here       = $PSScriptRoot
$finderRoot = Split-Path -Parent $here
if ([string]::IsNullOrWhiteSpace($WeRoot)) {
    $weRoot = Split-Path -Parent $finderRoot
}
else {
    $weRoot = [IO.Path]::GetFullPath(($WeRoot.Trim().Trim('"')))
}
$uiDir      = Join-Path $weRoot 'ui\dist'
$indexFile  = Join-Path $uiDir 'index.html'
$targetJs   = Join-Path $uiDir 'scripts\wallpaper-finder-we.js'
$backupDir  = Join-Path $here 'backup'
$backupHtml = Join-Path $backupDir 'index.html'
$sourceJs   = Join-Path $here 'wallpaper-finder-we.js'
$version    = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$watchScript = Join-Path $finderRoot 'watch-helper.ps1'
$runKey      = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$runName     = 'WallpaperFinderHelperWatch'
$psExe       = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

function Stop-HelperWatcher {
    try {
        Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine -match 'watch-helper\.ps1' } |
            ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    } catch { }
}

function Stop-AutoHelper {
    try {
        $helpers = @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue | Where-Object {
            $_.ProcessId -ne $PID -and $_.CommandLine -and ($_.CommandLine -match 'serve\.ps1') -and ($_.CommandLine -match '-NoBrowser')
        })
        if ($helpers.Count -eq 0) { return }
        try {
            $req = [System.Net.HttpWebRequest]::Create('http://localhost:17890/api/quit')
            $req.Method = 'POST'
            $req.ContentLength = 0
            $req.Proxy = $null
            $req.Timeout = 1200
            $resp = $req.GetResponse()
            $resp.Close()
        } catch { }
        Start-Sleep -Milliseconds 700
        foreach ($h in $helpers) {
            Stop-Process -Id $h.ProcessId -Force -ErrorAction SilentlyContinue
        }
    } catch { }
}

if (-not (Test-Path $indexFile)) {
    throw "Wallpaper Engine UI not found at $indexFile"
}

if ($Uninstall) {
    Stop-HelperWatcher
    Stop-AutoHelper
    try { Remove-ItemProperty -Path $runKey -Name $runName -ErrorAction SilentlyContinue } catch { }
    if (Test-Path $backupHtml) {
        Copy-Item $backupHtml $indexFile -Force
        Write-Host 'Restored ui\dist\index.html from backup.'
    }
    else {
        $html = [IO.File]::ReadAllText($indexFile)
        $html = [regex]::Replace($html, '<script src="scripts/wallpaper-finder-we\.js[^"]*"></script>', '')
        [IO.File]::WriteAllText($indexFile, $html, (New-Object Text.UTF8Encoding($false)))
        Write-Host 'Removed the injected script tag (no backup was found).'
    }
    if (Test-Path $targetJs) { Remove-Item $targetJs -Force }
    Write-Host 'Removed automatic helper watcher.'
    Write-Host 'Uninstalled. Restart Wallpaper Engine to see the normal Discover tab.'
    return
}

New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
if (-not (Test-Path $backupHtml)) {
    Copy-Item $indexFile $backupHtml -Force
    Write-Host "Backed up index.html to $backupHtml"
}

$html = [IO.File]::ReadAllText($indexFile)
$marker = 'wallpaper-finder-we.js'

if ($html.Contains($marker)) {
    if ($html -match 'wallpaper-finder-we\.js\?v=') {
        $html = [regex]::Replace($html, 'wallpaper-finder-we\.js\?v=\d+', "wallpaper-finder-we.js?v=$version")
    }
    else {
        $html = $html.Replace('wallpaper-finder-we.js', "wallpaper-finder-we.js?v=$version")
    }
    [IO.File]::WriteAllText($indexFile, $html, (New-Object Text.UTF8Encoding($false)))
    Copy-Item $sourceJs $targetJs -Force
    Write-Host "Already installed; refreshed wallpaper-finder-we.js (v=$version)."
}
else {
    $needle = '<script src="scripts/scripts.js"></script>'
    if (-not $html.Contains($needle)) {
        throw 'Could not find the scripts.js tag. This Wallpaper Engine UI version may have changed.'
    }
    $tag = '<script src="scripts/wallpaper-finder-we.js?v=' + $version + '"></script>'
    $html = $html.Replace($needle, $needle + $tag)
    [IO.File]::WriteAllText($indexFile, $html, (New-Object Text.UTF8Encoding($false)))
    Copy-Item $sourceJs $targetJs -Force
    Write-Host "Installed the free Discover feed (v=$version)."
}

if (Test-Path -LiteralPath $watchScript) {
    Stop-HelperWatcher
    Stop-AutoHelper
    try {
        if (-not (Test-Path -LiteralPath $runKey)) { New-Item -Path $runKey -Force | Out-Null }
        $watchCommand = '"' + $psExe + '" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $watchScript + '"'
        Set-ItemProperty -Path $runKey -Name $runName -Value $watchCommand
        Start-Process -FilePath $psExe -ArgumentList "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$watchScript`"" -WorkingDirectory $finderRoot -WindowStyle Hidden | Out-Null
        Write-Host 'The wallpaper helper will start and stop automatically with Wallpaper Engine.'
    }
    catch {
        Write-Host ('Warning: could not enable automatic helper startup: ' + $_.Exception.Message)
    }
}

Write-Host 'Restart Wallpaper Engine (or use Reload in the finder) to load it.'

