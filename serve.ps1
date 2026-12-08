#requires -version 5.1
<#
    Wallpaper Finder - free wallpaper sources, no Steam required.

    Runs a tiny local web server (no admin needed) that searches free
    animated-wallpaper sites and downloads MP4s straight into
    Wallpaper Engine's projects\myprojects folder.

    Usage:  .\start.cmd        (or)  powershell -ExecutionPolicy Bypass -File .\serve.ps1
#>
[CmdletBinding()]
param(
    [int]$Port = 17890,
    [string]$WeRoot,
    [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

$ScriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $WeRoot) { $WeRoot = Split-Path -Parent $ScriptRoot }
$PublicDir  = Join-Path $ScriptRoot 'public'
$CacheDir   = Join-Path $ScriptRoot '.cache\thumbs'
$MyProjects = Join-Path $WeRoot 'projects\myprojects'
$WeExe      = Join-Path $WeRoot 'wallpaper64.exe'

if (-not (Test-Path -LiteralPath $CacheDir)) {
    New-Item -ItemType Directory -Path $CacheDir -Force | Out-Null
}

if (-not (Test-Path -LiteralPath $MyProjects)) {
    throw "Wallpaper Engine projects folder not found: $MyProjects"
}

$UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

# ---------------------------------------------------------------- helpers

function Invoke-Page {
    param([string]$Url, $Session, [int]$Timeout = 45)
    $p = @{
        Uri             = $Url
        UseBasicParsing = $true
        TimeoutSec      = $Timeout
        Headers         = @{ 'User-Agent' = $UA }
    }
    if ($Session) { $p.WebSession = $Session }
    (Invoke-WebRequest @p).Content
}

function Send-Bytes {
    param($Context, [byte[]]$Bytes, [string]$ContentType, [int]$Status = 200)
    $Context.Response.StatusCode = $Status
    $Context.Response.ContentType = $ContentType
    # Wallpaper Engine's UI runs from file://, so its injected finder script
    # needs CORS to call these APIs.
    $Context.Response.Headers.Add('Access-Control-Allow-Origin', '*')
    $Context.Response.Headers.Add('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    $Context.Response.Headers.Add('Access-Control-Allow-Headers', 'Content-Type')
    $Context.Response.ContentLength64 = $Bytes.Length
    $Context.Response.OutputStream.Write($Bytes, 0, $Bytes.Length)
    $Context.Response.Close()
}

function Send-Json {
    param($Context, $Data, [int]$Status = 200)
    $json = ConvertTo-Json -InputObject $Data -Depth 8 -Compress
    Send-Bytes $Context ([Text.Encoding]::UTF8.GetBytes($json)) 'application/json; charset=utf-8' $Status
}

function Send-File {
    param($Context, [string]$Path, [string]$ContentType)
    if (-not (Test-Path -LiteralPath $Path)) { throw "Missing file: $Path" }
    Send-Bytes $Context ([IO.File]::ReadAllBytes($Path)) $ContentType
}

function Read-Json {
    param($Context)
    $reader = New-Object IO.StreamReader($Context.Request.InputStream, $Context.Request.ContentEncoding)
    try { $text = $reader.ReadToEnd() } finally { $reader.Dispose() }
    if ([string]::IsNullOrWhiteSpace($text)) { return $null }
    $text | ConvertFrom-Json
}

# ---------------------------------------------------------------- thumbnails

function Send-Thumb {
    param($Context, [string]$Url)

    if ([string]::IsNullOrWhiteSpace($Url)) { throw 'Missing image URL.' }

    $allowed = @(
        'https://motionbgs.com/',
        'https://www.desktophut.com/',
        'https://media.desktophut.com/'
    )
    $ok = $false
    foreach ($prefix in $allowed) {
        if ($Url.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { $ok = $true; break }
    }
    if (-not $ok) { throw 'Image host not allowed.' }

    $referer = 'https://motionbgs.com/'
    if ($Url -match 'desktophut') { $referer = 'https://www.desktophut.com/' }

    $ext = [IO.Path]::GetExtension(($Url -split '\?')[0]).ToLowerInvariant()
    if ($ext -notin @('.jpg', '.jpeg', '.png', '.webp', '.gif')) { $ext = '.jpg' }

    $sha = [Security.Cryptography.SHA1]::Create()
    $hash = ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Url)) | ForEach-Object { $_.ToString('x2') }) -join ''
    $cacheFile = Join-Path $CacheDir ($hash + $ext)

    if (-not (Test-Path -LiteralPath $cacheFile)) {
        $tmp = $cacheFile + '.tmp'
        Invoke-WebRequest -Uri $Url -OutFile $tmp -UseBasicParsing `
            -Headers @{ 'User-Agent' = $UA; 'Referer' = $referer } -TimeoutSec 40 | Out-Null
        Move-Item -LiteralPath $tmp -Destination $cacheFile -Force
    }

    $mime = @{
        '.jpg'  = 'image/jpeg'
        '.jpeg' = 'image/jpeg'
        '.png'  = 'image/png'
        '.webp' = 'image/webp'
        '.gif'  = 'image/gif'
    }
    Send-Bytes $Context ([IO.File]::ReadAllBytes($cacheFile)) $mime[$ext]
}

# ---------------------------------------------------------------- sources

function ConvertFrom-MotionBgs {
    param([string]$Html)

    $seen    = @{}
    $results = New-Object System.Collections.Generic.List[object]

    # Cards look like:
    #   <a title="Hinata Moonlit Blossom live wallpaper" href=/hinata-moonlit-blossom>
    #     <figure>...<img ... src=/i/c/364x205/media/10084/hinata-moonlit-blossom.3840x2160.jpg></figure>
    #     <span class=ttl>Hinata Moonlit Blossom</span> <span class=frm>4K</span>
    #   </a>
    foreach ($m in [regex]::Matches($html, '(?s)<a\s+title="([^"]+)"\s+href=(/[^ >]+)>(.*?)</a>')) {
        $href = $m.Groups[2].Value.Trim()
        if ($href -notmatch '^/[a-z0-9][a-z0-9-]+$') { continue }
        if ($seen.ContainsKey($href)) { continue }
        $seen[$href] = $true

        $body  = $m.Groups[3].Value
        $title = [regex]::Match($body, 'class=ttl>([^<]+)<').Groups[1].Value
        if (-not $title) { $title = $m.Groups[1].Value -replace '\s+live wallpaper\s*$', '' }

        $img = [regex]::Match($body, 'src=([^ >"]+\.(?:jpg|jpeg|png|webp))').Groups[1].Value
        $thumb = ''
        if ($img) {
            if ($img.StartsWith('/')) { $img = 'https://motionbgs.com' + $img }
            # the site serves the same image at several widths
            $thumb = $img -replace '/364x205/', '/546x308/'
        }

        $results.Add([pscustomobject]@{
            source = 'motionbgs'
            title  = $title.Trim()
            page   = "https://motionbgs.com$href"
            thumb  = $thumb
        })
    }
    $results
}

function Search-MotionBgs {
    param([string]$Query)
    $url = 'https://motionbgs.com/search?q=' + [Uri]::EscapeDataString($Query)
    ConvertFrom-MotionBgs (Invoke-Page $url)
}

function Get-MotionBgsHome {
    ConvertFrom-MotionBgs (Invoke-Page 'https://motionbgs.com/')
}

function ConvertFrom-Desktophut {
    param([string]$Html)

    $seen    = @{}
    $results = New-Object System.Collections.Generic.List[object]

    # Cards look like:
    #   <a href="/naruto-x-sasuke-live-wallpaper" class="wallpaper-card"
    #      title="Naruto x Sasuke Live Wallpaper - animated wallpaper">
    #      <img src="https://www.desktophut.com/images/1709140651.webp">
    foreach ($m in [regex]::Matches($html, '(?s)<a href="(/[^"]+)" class="wallpaper-card" title="([^"]+)"[^>]*>.{0,800}?<img src="([^"]+)"')) {
        $href = $m.Groups[1].Value
        if ($seen.ContainsKey($href)) { continue }
        if ($href -match '^/(popular|latest|new|tag|category|search|ai-|wallpaper-editor)') { continue }
        $seen[$href] = $true

        # the separator is an em dash (U+2014) on this site, not a hyphen
        $title = $m.Groups[2].Value -replace '\s*[-\u2013\u2014]\s*animated wallpaper\s*$', ''

        $results.Add([pscustomobject]@{
            source = 'desktophut'
            title  = $title.Trim()
            page   = "https://www.desktophut.com$href"
            thumb  = $m.Groups[3].Value
        })
    }
    $results
}

function Search-Desktophut {
    param([string]$Query)

    $session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
    $landing = Invoke-Page 'https://www.desktophut.com/' -Session $session
    $token   = [regex]::Match($landing, 'name="_token" value="([^"]+)"').Groups[1].Value
    if (-not $token) { throw 'could not obtain search token' }

    $p = @{
        Uri             = 'https://www.desktophut.com/search'
        Method          = 'Post'
        Body            = @{ _token = $token; term = $Query }
        UseBasicParsing = $true
        WebSession      = $session
        Headers         = @{ 'User-Agent' = $UA }
        TimeoutSec      = 45
    }
    ConvertFrom-Desktophut ((Invoke-WebRequest @p).Content)
}

function Get-DesktophutPopular {
    ConvertFrom-Desktophut (Invoke-Page 'https://www.desktophut.com/popular-live-wallpapers')
}

# ---------------------------------------------------------------- discover

$script:DiscoverCache = @{}

function Merge-Feeds {
    param($First, $Second, [int]$Limit = 36)
    $out = New-Object System.Collections.Generic.List[object]
    $i = 0
    while ($out.Count -lt $Limit -and ($i -lt $First.Count -or $i -lt $Second.Count)) {
        if ($i -lt $First.Count -and $out.Count -lt $Limit) { $out.Add($First[$i]) }
        if ($i -lt $Second.Count -and $out.Count -lt $Limit) { $out.Add($Second[$i]) }
        $i++
    }
    $out
}

function Get-DiscoverFeed {
    param([string]$Topic = 'trending', [switch]$Fresh)

    $key = $Topic.ToLowerInvariant()
    $now = Get-Date

    if (-not $Fresh -and $script:DiscoverCache.ContainsKey($key)) {
        $hit = $script:DiscoverCache[$key]
        if (($now - $hit.time).TotalMinutes -lt 10) { return $hit.data }
    }

    $errors  = New-Object System.Collections.Generic.List[string]
    $motion  = @()
    $desktop = @()

    if ($key -eq 'trending') {
        try { $motion  = @(Get-MotionBgsHome) }       catch { $errors.Add("motionbgs: $($_.Exception.Message)") }
        try { $desktop = @(Get-DesktophutPopular) }   catch { $errors.Add("desktophut: $($_.Exception.Message)") }
        $motion  = @($motion  | Select-Object -First 26)
        $desktop = @($desktop | Select-Object -First 14)
    }
    else {
        $queries = @{
            anime = 'anime'; games = 'game'; nature = 'nature'; cars = 'car';
            space = 'space'; movies = 'movie'; cyberpunk = 'cyberpunk'
        }
        $query = $key
        if ($queries.ContainsKey($key)) { $query = $queries[$key] }

        try { $motion  = @(Search-MotionBgs $query) } catch { $errors.Add("motionbgs: $($_.Exception.Message)") }
        try { $desktop = @(Search-Desktophut $query) } catch { $errors.Add("desktophut: $($_.Exception.Message)") }
        $motion  = @($motion  | Select-Object -First 20)
        $desktop = @($desktop | Select-Object -First 16)
    }

    $merged = Merge-Feeds $motion $desktop 36

    $data = [pscustomobject]@{
        topic   = $key
        results = @($merged)
        errors  = @($errors)
    }
    $script:DiscoverCache[$key] = @{ time = $now; data = $data }
    $data
}

# ---------------------------------------------------------------- download

function Save-Wallpaper {
    param(
        [string]$Source,
        [string]$PageUrl,
        [string]$Title,
        [string]$Quality
    )

    if ($Source -eq 'motionbgs') {
        if ($PageUrl -notmatch '^https://motionbgs\.com/') { throw 'Invalid motionbgs page URL.' }
        $page = Invoke-Page $PageUrl
        $m = [regex]::Match($page, 'https?://motionbgs\.com/media/(\d+)/([a-z0-9-]+)\.(?:960x540|1920x1080|3840x2160)\.mp4')
        if (-not $m.Success) { throw 'This item has no downloadable MP4 on motionbgs.' }
        $id   = $m.Groups[1].Value
        $slug = $m.Groups[2].Value
        $res  = '3840x2160'
        if ($Quality -eq '1080p') { $res = '1920x1080' }
        $url  = "https://motionbgs.com/media/$id/$slug.$res.mp4"
        $fallback = $slug
    }
    elseif ($Source -eq 'desktophut') {
        if ($PageUrl -notmatch '^https://www\.desktophut\.com/') { throw 'Invalid desktophut page URL.' }
        $page = Invoke-Page $PageUrl
        $url  = [regex]::Match($page, 'https?://media\.desktophut\.com/files/[^"''\s>]+\.mp4').Value
        if (-not $url) { throw 'This item has no direct MP4 download on desktophut.' }
        $fallback = [regex]::Match($PageUrl, '/([^/]+)/?$').Groups[1].Value
    }
    else {
        throw "Unknown source: $Source"
    }

    $name = $Title
    if ([string]::IsNullOrWhiteSpace($name)) { $name = $fallback }
    $safe = ($name -replace '[\\/:*?"<>|]', ' ' -replace '\s+', ' ').Trim().TrimEnd('.')
    if ([string]::IsNullOrWhiteSpace($safe)) { $safe = 'wallpaper' }
    if ($safe.Length -gt 120) { $safe = $safe.Substring(0, 120).Trim() }

    $dest = Join-Path $MyProjects ($safe + '.mp4')
    $n = 2
    while (Test-Path -LiteralPath $dest) {
        $existing = Get-Item -LiteralPath $dest
        if ($existing.Length -gt 0) {
            return [pscustomobject]@{ path = $dest; bytes = $existing.Length; existing = $true }
        }
        $dest = Join-Path $MyProjects ("$safe ($n).mp4")
        $n++
    }

    Invoke-WebRequest -Uri $url -OutFile $dest -UseBasicParsing -Headers @{ 'User-Agent' = $UA } -TimeoutSec 600 | Out-Null

    if (-not (Test-Path -LiteralPath $dest)) { throw 'Download failed - no file was written.' }
    $size = (Get-Item -LiteralPath $dest).Length
    if ($size -lt 1024) {
        Remove-Item -LiteralPath $dest -Force -ErrorAction SilentlyContinue
        throw 'Download failed - the server returned an empty file.'
    }
    [pscustomobject]@{ path = $dest; bytes = $size; existing = $false }
}

# ---------------------------------------------------------------- app state

function Get-Status {
    $videos = @(Get-ChildItem -LiteralPath $MyProjects -File -Filter '*.mp4' -ErrorAction SilentlyContinue)
    [pscustomobject]@{
        myprojects    = $MyProjects
        videos        = $videos.Count
        engineRunning = [bool](Get-Process wallpaper64 -ErrorAction SilentlyContinue)
        install       = $WeRoot
    }
}

function Restart-Engine {
    Get-Process wallpaperui, wallpaper64, wallpaper32 -ErrorAction SilentlyContinue |
        Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 1500

    # Use Wallpaper Engine's own launcher. Starting wallpaper64.exe directly
    # leaves the UI unable to load its local files, while launcher.exe sets up
    # the normal UI/engine pair (including the browse page).
    $launcher = Join-Path $WeRoot 'launcher.exe'
    if (Test-Path -LiteralPath $launcher) {
        Start-Process -FilePath $launcher -WorkingDirectory $WeRoot
    }
    elseif (Test-Path -LiteralPath $WeExe) {
        Start-Process -FilePath $WeExe -WorkingDirectory $WeRoot
    }

    Start-Sleep -Seconds 4
    $running = [bool](Get-Process wallpaper64, wallpaperui -ErrorAction SilentlyContinue)
    [pscustomobject]@{ ok = $true; launched = $running }
}

function Show-InExplorer {
    param([string]$Path)
    if ($Path -and (Test-Path -LiteralPath $Path)) {
        Start-Process explorer.exe -ArgumentList "/select,`"$Path`""
    }
    else {
        Start-Process explorer.exe -ArgumentList "`"$MyProjects`""
    }
}

# ---------------------------------------------------------------- server

$listener = $null
$actualPort = $Port
for ($candidate = $Port; $candidate -lt ($Port + 10); $candidate++) {
    try {
        $probe = New-Object Net.HttpListener
        $probe.Prefixes.Add("http://localhost:$candidate/")
        $probe.Start()
        $listener = $probe
        $actualPort = $candidate
        break
    }
    catch {
        try { $probe.Close() } catch { }
    }
}
if (-not $listener) { throw "No free port between $Port and $($Port + 9). Close the other instance first." }

$url = "http://localhost:$actualPort/"

Write-Host ''
Write-Host '  WALLPAPER FINDER' -ForegroundColor White
Write-Host "  $url" -ForegroundColor Cyan
Write-Host "  downloading to: $MyProjects" -ForegroundColor DarkGray
Write-Host '  close this window or press Ctrl+C to stop' -ForegroundColor DarkGray
Write-Host ''

if (-not $NoBrowser) { Start-Process $url }

$mime = @{
    '.html' = 'text/html; charset=utf-8'
    '.css'  = 'text/css; charset=utf-8'
    '.js'   = 'application/javascript; charset=utf-8'
    '.svg'  = 'image/svg+xml'
    '.png'  = 'image/png'
    '.ico'  = 'image/x-icon'
}

try {
    while ($listener.IsListening) {
        $ctx  = $listener.GetContext()
        $req  = $ctx.Request
        $path = $req.Url.AbsolutePath
        $quit = $false

        try {
            if ($req.HttpMethod -eq 'OPTIONS') {
                Send-Bytes $ctx ([byte[]]@()) 'text/plain' 204
            }
            elseif ($req.HttpMethod -eq 'GET' -and ($path -eq '/' -or $path -eq '/index.html')) {
                Send-File $ctx (Join-Path $PublicDir 'index.html') 'text/html; charset=utf-8'
            }
            elseif ($req.HttpMethod -eq 'GET' -and $path -match '^/(app\.js|style\.css)$') {
                $file = Join-Path $PublicDir $path.TrimStart('/')
                Send-File $ctx $file $mime[[IO.Path]::GetExtension($file)]
            }
            elseif ($req.HttpMethod -eq 'GET' -and $path -eq '/api/discover') {
                $topic = [string]$req.QueryString['topic']
                if ([string]::IsNullOrWhiteSpace($topic)) { $topic = 'trending' }
                $fresh = ([string]$req.QueryString['refresh'] -eq '1')
                Send-Json $ctx (Get-DiscoverFeed $topic -Fresh:$fresh)
            }
            elseif ($req.HttpMethod -eq 'GET' -and $path -eq '/api/thumb') {
                $imageUrl = [Uri]::UnescapeDataString([string]$req.QueryString['u'])
                Send-Thumb $ctx $imageUrl
            }
            elseif ($req.HttpMethod -eq 'GET' -and $path -eq '/api/status') {
                Send-Json $ctx (Get-Status)
            }
            elseif ($req.HttpMethod -eq 'POST' -and $path -eq '/api/search') {
                $body   = Read-Json $ctx
                $query  = [string]$body.q
                $source = [string]$body.source
                if ([string]::IsNullOrWhiteSpace($query)) { throw 'Type something to search for.' }

                $items  = @()
                $errors = @()
                if ($source -eq 'all' -or $source -eq 'motionbgs') {
                    try { $items += @(Search-MotionBgs $query) }
                    catch { $errors += "motionbgs: $($_.Exception.Message)" }
                }
                if ($source -eq 'all' -or $source -eq 'desktophut') {
                    try { $items += @(Search-Desktophut $query) }
                    catch { $errors += "desktophut: $($_.Exception.Message)" }
                }
                if ($items.Count -eq 0 -and $errors.Count -gt 0) { throw ($errors -join ' | ') }

                Send-Json $ctx ([pscustomobject]@{
                    results = @($items)
                    errors  = @($errors)
                })
            }
            elseif ($req.HttpMethod -eq 'POST' -and $path -eq '/api/download') {
                $body = Read-Json $ctx
                $saved = Save-Wallpaper -Source $body.source -PageUrl $body.page -Title $body.title -Quality $body.quality
                Send-Json $ctx ([pscustomobject]@{
                    ok       = $true
                    path     = $saved.path
                    name     = (Split-Path -Leaf $saved.path)
                    mb       = [math]::Round($saved.bytes / 1MB, 1)
                    existing = $saved.existing
                })
            }
            elseif ($req.HttpMethod -eq 'POST' -and $path -eq '/api/reveal') {
                $body = Read-Json $ctx
                Show-InExplorer -Path ([string]$body.path)
                Send-Json $ctx ([pscustomobject]@{ ok = $true })
            }
            elseif ($req.HttpMethod -eq 'POST' -and $path -eq '/api/reload') {
                Send-Json $ctx (Restart-Engine)
            }
            elseif ($req.HttpMethod -eq 'POST' -and $path -eq '/api/quit') {
                Send-Json $ctx ([pscustomobject]@{ ok = $true })
                $quit = $true
            }
            else {
                Send-Json $ctx ([pscustomobject]@{ ok = $false; error = 'Not found' }) 404
            }
        }
        catch {
            try {
                Send-Json $ctx ([pscustomobject]@{ ok = $false; error = $_.Exception.Message }) 500
            }
            catch { }
        }

        if ($quit) { break }
    }
}
finally {
    try { $listener.Stop(); $listener.Close() } catch { }
    Write-Host '  stopped.' -ForegroundColor DarkGray
}
