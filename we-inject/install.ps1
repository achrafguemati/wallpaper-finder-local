param([switch]$Uninstall)

$ErrorActionPreference = 'Stop'

$here       = $PSScriptRoot
$finderRoot = Split-Path -Parent $here
$weRoot     = Split-Path -Parent $finderRoot
$uiDir      = Join-Path $weRoot 'ui\dist'
$indexFile  = Join-Path $uiDir 'index.html'
$targetJs   = Join-Path $uiDir 'scripts\wallpaper-finder-we.js'
$backupDir  = Join-Path $here 'backup'
$backupHtml = Join-Path $backupDir 'index.html'
$sourceJs   = Join-Path $here 'wallpaper-finder-we.js'

if (-not (Test-Path $indexFile)) {
    throw "Wallpaper Engine UI not found at $indexFile"
}

if ($Uninstall) {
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
    Copy-Item $sourceJs $targetJs -Force
    Write-Host 'Already installed; refreshed wallpaper-finder-we.js.'
}
else {
    $needle = '<script src="scripts/scripts.js"></script>'
    if (-not $html.Contains($needle)) {
        throw 'Could not find the scripts.js tag. This Wallpaper Engine UI version may have changed.'
    }
    $tag = '<script src="scripts/wallpaper-finder-we.js?v=1"></script>'
    $html = $html.Replace($needle, $needle + $tag)
    [IO.File]::WriteAllText($indexFile, $html, (New-Object Text.UTF8Encoding($false)))
    Copy-Item $sourceJs $targetJs -Force
    Write-Host 'Installed the Discover overlay.'
}

Write-Host 'Restart Wallpaper Engine (or use Reload in the finder) to load it.'
