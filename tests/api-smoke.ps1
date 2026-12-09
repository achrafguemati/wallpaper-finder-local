param(
    [int]$Port = 17890,
    [switch]$DownloadScene,
    [switch]$Pagination
)

$ErrorActionPreference = 'Stop'
$base = "http://localhost:$Port"
$failures = New-Object System.Collections.Generic.List[string]

function Test-Url([string]$Name, [string]$Path, [scriptblock]$Check) {
    try {
        $data = Invoke-RestMethod -Uri ($base + $Path) -Method Get -TimeoutSec 60
        $problem = & $Check $data
        if ($problem) { $failures.Add("$Name`: $problem") }
        else { Write-Host "PASS $Name" -ForegroundColor Green }
    }
    catch {
        $failures.Add("$Name`: $($_.Exception.Message)")
    }
}

function Post-Json([string]$Path, $Body) {
    Invoke-RestMethod -Uri ($base + $Path) -Method Post -ContentType 'application/json' -Body ($Body | ConvertTo-Json -Compress) -TimeoutSec 900
}

Test-Url 'status' '/api/status' {
    param($d)
    if (-not $d.myprojects) { 'missing myprojects' }
}

Test-Url 'motionbgs preview' '/api/preview?source=motionbgs&page=https%3A%2F%2Fmotionbgs.com%2Fcolumbina-moongoddess' {
    param($d)
    if (-not $d.ok) { 'ok is false' }
    elseif ($d.kind -ne 'video') { "kind=$($d.kind)" }
    elseif ($d.preview -notmatch '\.960x540\.mp4') { "preview=$($d.preview)" }
    elseif (@($d.qualities).Count -lt 2) { 'missing video qualities' }
}

Test-Url 'desktophut scene preview' '/api/preview?source=desktophut&page=https%3A%2F%2Fwww.desktophut.com%2Fsamurai-under-red-moon-live-wallpaper-sji3' {
    param($d)
    if (-not $d.ok) { 'ok is false' }
    elseif ($d.kind -ne 'scene') { "kind=$($d.kind)" }
    elseif ($d.preview -notmatch 'previews/.+-player\.mp4') { "preview=$($d.preview)" }
    elseif (@($d.qualities).Count -lt 1) { 'missing scene quality' }
}

Test-Url 'library' '/api/library' {
    param($d)
    if (-not $d.ok) { 'ok is false' }
    elseif ($null -eq $d.entries) { 'missing entries' }
}

if ($Pagination) {
    try {
        $p1 = Invoke-RestMethod -Uri "$base/api/discover?topic=trending&page=1" -Method Get -TimeoutSec 120
        $p2 = Invoke-RestMethod -Uri "$base/api/discover?topic=trending&page=2" -Method Get -TimeoutSec 120
        if ($p2.page -ne 2) { $failures.Add('pagination: page=2 not echoed') }
        if (-not $p2.results -or $p2.results.Count -lt 5) { $failures.Add('pagination: page 2 returned too few items') }
        $pages1 = @($p1.results | ForEach-Object { $_.page })
        $pages2 = @($p2.results | ForEach-Object { $_.page })
        if (($pages1 | Where-Object { $pages2 -contains $_ }).Count -gt 0) { $failures.Add('pagination: page 2 duplicates page 1') }
        $anime = Invoke-RestMethod -Uri "$base/api/discover?topic=anime&page=2" -Method Get -TimeoutSec 120
        if (-not $anime.results -or $anime.results.Count -lt 5) { $failures.Add('pagination: topic page 2 returned too few items') }

        $s1 = Post-Json '/api/search' @{ q = 'anime'; source = 'all'; page = 1 }
        $s2 = Post-Json '/api/search' @{ q = 'anime'; source = 'all'; page = 2 }
        if ($s2.page -ne 2) { $failures.Add('search pagination: page=2 not echoed') }
        if (-not $s2.results -or $s2.results.Count -lt 3) { $failures.Add('search pagination: page 2 returned too few items') }
        $sp1 = @($s1.results | ForEach-Object { $_.page })
        $sp2 = @($s2.results | ForEach-Object { $_.page })
        if (($sp1 | Where-Object { $sp2 -contains $_ }).Count -gt 0) { $failures.Add('search pagination: page 2 duplicates page 1') }
        if ($failures.Count -eq 0) { Write-Host 'PASS pagination' -ForegroundColor Green }
    }
    catch {
        $failures.Add("pagination: $($_.Exception.Message)")
    }
}

if ($DownloadScene) {
    try {
        $scenePage = 'https://www.desktophut.com/samurai-under-red-moon-live-wallpaper-sji3'
        $preview = Invoke-RestMethod -Uri ("$base/api/preview?source=desktophut&page=" + [Uri]::EscapeDataString($scenePage)) -Method Get -TimeoutSec 60
        $body = @{
            source  = 'desktophut'
            page    = $scenePage
            title   = 'Smoke Scene'
            quality = 'scene'
            thumb   = $preview.poster
        }
        $saved = Post-Json '/api/download' $body
        if (-not $saved.ok) { $failures.Add('scene download: ok is false') }
        elseif ($saved.type -ne 'scene') { $failures.Add("scene download: type=$($saved.type)") }
        elseif (-not (Test-Path -LiteralPath (Join-Path $saved.folder 'project.json'))) { $failures.Add('scene download: project.json missing') }
        elseif (-not (Test-Path -LiteralPath (Join-Path $saved.folder 'scene.pkg'))) { $failures.Add('scene download: scene.pkg missing') }
        elseif (-not (Test-Path -LiteralPath (Join-Path $saved.folder 'preview.jpg'))) { $failures.Add('scene download: preview.jpg missing') }
        else { Write-Host 'PASS scene download' -ForegroundColor Green }

        $lib = Invoke-RestMethod -Uri "$base/api/library" -Method Get -TimeoutSec 60
        $entry = $lib.entries | Where-Object { $_.page -eq $scenePage } | Select-Object -First 1
        if (-not $entry) { $failures.Add('scene download: downloaded entry missing from library') }
        elseif (-not $entry.thumb) { $failures.Add('scene download: library entry has no thumb') }
        else { Write-Host 'PASS library thumb' -ForegroundColor Green }

        $used = Post-Json '/api/use' @{ path = (Join-Path $saved.folder 'project.json') }
        if (-not $used.ok -or -not $used.applied) { $failures.Add('use: not applied') }
        else { Write-Host 'PASS use' -ForegroundColor Green }
    }
    catch {
        $failures.Add("scene flow: $($_.Exception.Message)")
    }
}

# four-source search
try {
    $d = Post-Json '/api/search' @{ q = 'naruto'; sources = 'all'; page = 1 }
    if ($d.results.Count -lt 30) { throw "expected >=30 results, got $($d.results.Count)" }
    if (-not ($d.results | Where-Object { $_.source -eq 'moewalls' })) { throw 'no moewalls results' }
    if (-not ($d.results | Where-Object { $_.source -eq 'wallpaperwaifu' })) { throw 'no wallpaperwaifu results' }
    $titles = ($d.results | Where-Object { $_.title -match '(?i)naruto' }).Count
    if ($titles -lt 20) { throw "expected >=20 naruto titles, got $titles" }
    Write-Host 'PASS four-source search' -ForegroundColor Green
}
catch { $failures.Add("four-source search: $($_.Exception.Message)") }

# four-source discover
try {
    $d = Invoke-RestMethod -Uri "$base/api/discover?topic=trending&page=1&sources=all" -Method Get -TimeoutSec 60
    if (-not ($d.results | Where-Object { $_.source -eq 'moewalls' -or $_.source -eq 'wallpaperwaifu' })) { throw 'no new-source items in discover' }
    Write-Host 'PASS four-source discover' -ForegroundColor Green
}
catch { $failures.Add("four-source discover: $($_.Exception.Message)") }

# default search keeps legacy two-source behavior
try {
    $d = Post-Json '/api/search' @{ q = 'naruto'; source = 'all'; page = 1 }
    if ($d.results | Where-Object { $_.source -eq 'moewalls' -or $_.source -eq 'wallpaperwaifu' }) { throw 'legacy search leaked new sources' }
    Write-Host 'PASS legacy search stays two-source' -ForegroundColor Green
}
catch { $failures.Add("legacy search isolation: $($_.Exception.Message)") }

if ($failures.Count -gt 0) {
    Write-Host ''
    foreach ($f in $failures) { Write-Host "FAIL $f" -ForegroundColor Red }
    exit 1
}

Write-Host ''
Write-Host 'All API smoke checks passed.' -ForegroundColor Green
