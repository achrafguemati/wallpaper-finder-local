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
$PublicDir   = Join-Path $ScriptRoot 'public'
$CacheDir    = Join-Path $ScriptRoot '.cache\thumbs'
$CoverDir    = Join-Path $ScriptRoot '.cache\covers'
$LibraryFile = Join-Path $ScriptRoot '.cache\library.json'
$MyProjects  = Join-Path $WeRoot 'projects\myprojects'
$WeExe       = Join-Path $WeRoot 'wallpaper64.exe'
$FfmpegExe   = $null
$FfprobeExe  = $null
try { $FfmpegExe = (Get-Command ffmpeg.exe -ErrorAction Stop).Source } catch { }
try { $FfprobeExe = (Get-Command ffprobe.exe -ErrorAction Stop).Source } catch { }
$script:H264Encoder = 'libx264'
if ($FfmpegExe) {
    try {
        $encoders = (& $FfmpegExe -hide_banner -encoders 2>$null | Out-String)
        if ($encoders -match 'h264_nvenc') { $script:H264Encoder = 'h264_nvenc' }
    }
    catch { }
}
# path|size|mtime -> whether the file is a complete MP4/MOV
$script:VideoValidity = @{}

if (-not (Test-Path -LiteralPath $CacheDir)) {
    New-Item -ItemType Directory -Path $CacheDir -Force | Out-Null
}
if (-not (Test-Path -LiteralPath $CoverDir)) {
    New-Item -ItemType Directory -Path $CoverDir -Force | Out-Null
}

if (-not (Test-Path -LiteralPath $MyProjects)) {
    throw "Wallpaper Engine projects folder not found: $MyProjects"
}

$UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
$script:WarmPages = @{}

# ---------------------------------------------------------------- helpers

function Invoke-Page {
    param([string]$Url, $Session, [int]$Timeout = 45)
    $warm = $script:WarmPages[$Url]
    if ($warm -and ((Get-Date) - $warm.time).TotalSeconds -lt 90) {
        return $warm.content
    }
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
    # The injected finder lives in CEF, which otherwise caches JSON GETs and
    # serves stale library/discover data after installs.
    $Context.Response.Headers.Add('Cache-Control', 'no-store, no-cache, must-revalidate')
    $Context.Response.Headers.Add('Pragma', 'no-cache')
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

function Get-SafeName {
    param([string]$Name, [string]$Fallback = 'wallpaper')
    $safe = $Name
    if ([string]::IsNullOrWhiteSpace($safe)) { $safe = $Fallback }
    $safe = ($safe -replace '[\\/:*?"<>|]', ' ' -replace '\s+', ' ').Trim().TrimEnd('.')
    if ([string]::IsNullOrWhiteSpace($safe)) { $safe = 'wallpaper' }
    if ($safe -match '^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$') { $safe = '_' + $safe }
    if ($safe.Length -gt 120) { $safe = $safe.Substring(0, 120).Trim() }
    $safe
}

function Format-LibraryTitle {
    param([string]$Raw)
    $title = [string]$Raw
    $title = ($title -replace '\.\d{3,4}x\d{3,4}$', '').Trim()
    $title = $title -replace '[_-]+', ' '
    if ($title -cmatch '^[a-z0-9 .,''!()+]+$') {
        $title = (Get-Culture).TextInfo.ToTitleCase($title)
    }
    $title = $title -replace '\s{2,}', ' '
    if ([string]::IsNullOrWhiteSpace($title)) { return [string]$Raw }
    $title.Trim()
}

function Get-CoverUrl {
    param([string]$VideoPath)
    'http://localhost:' + $Port + '/api/cover?path=' + [Uri]::EscapeDataString($VideoPath)
}

function Get-LocalPreviewFile {
    param([string]$SourcePath)

    try {
        if ([string]::IsNullOrWhiteSpace($SourcePath)) { return $null }
        $candidate = $SourcePath
        if (-not [IO.Path]::IsPathRooted($candidate)) { $candidate = Join-Path $WeRoot $candidate }
        $full = [IO.Path]::GetFullPath($candidate)
        $root = [IO.Path]::GetFullPath((Join-Path $WeRoot 'projects')).TrimEnd('\') + '\'
        if (-not $full.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { return $null }

        $dir = if (Test-Path -LiteralPath $full -PathType Container) { $full } else { Split-Path -Parent $full }
        foreach ($name in @('preview.jpg', 'preview.gif', 'preview.png', 'thumbnail.jpg')) {
            $preview = Join-Path $dir $name
            if (Test-Path -LiteralPath $preview -PathType Leaf) { return $preview }
        }
        if ((Test-Path -LiteralPath $full -PathType Leaf) -and (Test-VideoPlayable $full)) {
            return Get-CoverFile $full
        }
    }
    catch { }
    return $null
}

function Get-CoverFile {
    param([string]$VideoPath)

    try {
        if (-not (Test-Path -LiteralPath $VideoPath -PathType Leaf)) { return $null }
        $item = Get-Item -LiteralPath $VideoPath
        $key = $VideoPath.ToLowerInvariant() + '|' + $item.Length + '|' + $item.LastWriteTimeUtc.Ticks
        $sha = [Security.Cryptography.SHA1]::Create()
        try {
            $hash = -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($key)) |
                ForEach-Object { $_.ToString('x2') })
        }
        finally { $sha.Dispose() }

        $cover = Join-Path $CoverDir ($hash + '.jpg')
        if (Test-Path -LiteralPath $cover) {
            if ((Get-Item -LiteralPath $cover).Length -gt 0) { return $cover }
        }
        if (-not $FfmpegExe) { return $null }

        foreach ($seek in @('3', '0')) {
            $tmp = $cover + '.tmp.jpg'
            Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
            $quotedIn  = '"' + $VideoPath + '"'
            $quotedOut = '"' + $tmp + '"'
            $args = @(
                '-hide_banner', '-loglevel', 'error', '-y',
                '-ss', $seek, '-i', $quotedIn,
                '-frames:v', '1', '-vf', 'scale=640:-2',
                '-q:v', '3', $quotedOut
            )
            try {
                $proc = Start-Process -FilePath $FfmpegExe -ArgumentList $args -WindowStyle Hidden -PassThru
                $finished = $proc.WaitForExit(20000)
                if (-not $finished) {
                    try { $proc.Kill() } catch { }
                    continue
                }
                if ($proc.ExitCode -eq 0 -and (Test-Path -LiteralPath $tmp) -and
                    (Get-Item -LiteralPath $tmp).Length -gt 0) {
                    Move-Item -LiteralPath $tmp -Destination $cover -Force
                    return $cover
                }
            }
            catch { }
        }
        return $null
    }
    catch { return $null }
}

function Get-VideoInfo {
    param([string]$VideoPath)

    $info = [pscustomobject]@{ codec = ''; width = 0; height = 0; brand = '' }
    if ([string]::IsNullOrWhiteSpace($VideoPath) -or
        -not (Test-Path -LiteralPath $VideoPath -PathType Leaf)) { return $info }

    if ($FfprobeExe) {
        try {
            $lines = & $FfprobeExe -v error -select_streams v:0 `
                -show_entries stream=codec_name,width,height:format_tags=major_brand `
                -of default=noprint_wrappers=1 $VideoPath 2>$null
            foreach ($line in @($lines)) {
                $parts = ([string]$line) -split '=', 2
                if ($parts.Count -ne 2) { continue }
                $value = $parts[1].Trim()
                switch ($parts[0].Trim()) {
                    'codec_name' { $info.codec = $value.ToLowerInvariant() }
                    'TAG:major_brand' { $info.brand = $value.ToLowerInvariant() }
                    'width' {
                        $w = 0
                        if ([int]::TryParse($value, [ref]$w) -and $w -gt 0) { $info.width = $w }
                    }
                    'height' {
                        $h = 0
                        if ([int]::TryParse($value, [ref]$h) -and $h -gt 0) { $info.height = $h }
                    }
                }
            }
        }
        catch { }
    }
    elseif ($FfmpegExe) {
        try {
            $text = (& $FfmpegExe -hide_banner -i $VideoPath 2>&1 | Out-String)
            $m = [regex]::Match($text, 'Video:\s*([a-z0-9_]+)')
            if ($m.Success) { $info.codec = $m.Groups[1].Value.ToLowerInvariant() }
        }
        catch { }
    }
    return $info
}

function ConvertTo-H264Video {
    param([string]$VideoPath)

    if (-not $FfmpegExe) { return $false }
    if (-not (Test-Path -LiteralPath $VideoPath -PathType Leaf)) { return $false }

    $info = Get-VideoInfo $VideoPath
    if ($info.codec -ne 'hevc' -and $info.codec -ne 'h265') { return $true }

    $tmp = $VideoPath + '.h264.tmp'
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue

    $filters = @()
    if ($info.width -gt 1920) {
        $filters = @('-vf', 'scale=1920:-2:flags=lanczos')
    }

    $attempts = @()
    if ($script:H264Encoder -eq 'h264_nvenc') {
        $attempts += ,@('-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', '23', '-b:v', '0')
    }
    $attempts += ,@('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21')

    foreach ($encoder in $attempts) {
        Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
        $quotedIn  = '"' + $VideoPath + '"'
        $quotedOut = '"' + $tmp + '"'
        $ffArgs = @(
            '-hide_banner', '-loglevel', 'error', '-y',
            '-i', $quotedIn
        ) + $filters + $encoder + @(
            '-pix_fmt', 'yuv420p', '-an', '-movflags', '+faststart',
            '-f', 'mp4', $quotedOut
        )
        try {
            $proc = Start-Process -FilePath $FfmpegExe -ArgumentList $ffArgs `
                -WindowStyle Hidden -PassThru
            if (-not $proc.WaitForExit(900000)) {
                try { $proc.Kill() } catch { }
                continue
            }
            if ($proc.ExitCode -ne 0) { continue }
            if (-not (Test-Path -LiteralPath $tmp) -or (Get-Item -LiteralPath $tmp).Length -lt 1024) { continue }

            $check = Get-VideoInfo $tmp
            if ($check.codec -ne 'h264' -or $check.width -le 0) { continue }

            Move-Item -LiteralPath $tmp -Destination $VideoPath -Force
            return $true
        }
        catch { }
    }

    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
    return $false
}

function Repair-FragmentedMp4 {
    param([string]$VideoPath)

    # Without ffprobe/ffmpeg we cannot detect or remux a fragmented MP4, so
    # leave the file alone instead of failing every download.
    if (-not $FfmpegExe -or -not $FfprobeExe) { return $true }
    if (-not (Test-Path -LiteralPath $VideoPath -PathType Leaf)) { return $false }

    $info = Get-VideoInfo $VideoPath
    # Fragmented MP4s (moof boxes) are common for DASH downloads. Wallpaper
    # Engine's DirectShow stack refuses to open them, even when the video is
    # valid H.264. Remuxing to a regular MP4 fixes playback losslessly.
    if ($info.brand -ne 'dash' -and $info.brand -ne 'iso6') { return $true }

    $tmp = $VideoPath + '.remux.tmp'
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue

    $quotedIn  = '"' + $VideoPath + '"'
    $quotedOut = '"' + $tmp + '"'
    $ffArgs = @(
        '-hide_banner', '-loglevel', 'error', '-y',
        '-i', $quotedIn,
        '-c', 'copy', '-movflags', '+faststart',
        '-f', 'mp4', $quotedOut
    )
    try {
        $proc = Start-Process -FilePath $FfmpegExe -ArgumentList $ffArgs `
            -WindowStyle Hidden -PassThru
        if (-not $proc.WaitForExit(300000)) {
            try { $proc.Kill() } catch { }
            Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
            return $false
        }
        if ($proc.ExitCode -ne 0) {
            Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
            return $false
        }
        if (-not (Test-Path -LiteralPath $tmp) -or (Get-Item -LiteralPath $tmp).Length -lt 1024) {
            Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
            return $false
        }

        $check = Get-VideoInfo $tmp
        if ($check.codec -ne $info.codec -or $check.width -le 0 -or
            $check.brand -eq 'dash' -or $check.brand -eq 'iso6') {
            Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
            return $false
        }

        Move-Item -LiteralPath $tmp -Destination $VideoPath -Force
        return $true
    }
    catch {
        Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
        return $false
    }
}

function Test-VideoPlayable {
    param([string]$Path)

    if ([string]::IsNullOrWhiteSpace($Path)) { return $false }
    if ($Path -notmatch '\.(mp4|mov)$') { return $true }

    try {
        if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
        $item = Get-Item -LiteralPath $Path
        $key = $Path.ToLowerInvariant() + '|' + $item.Length + '|' + $item.LastWriteTimeUtc.Ticks
        if ($script:VideoValidity.ContainsKey($key)) {
            return [bool]$script:VideoValidity[$key]
        }

        # A complete MP4/MOV must contain both ftyp and moov. Broken downloads
        # (the usual cause of blank Installed cards) have ftyp + mdat but no
        # moov. Reading only the head and tail keeps this fast: ffprobe takes
        # ~1s per file and would freeze the library for a minute and a half.
        $valid = $false
        $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
        try {
            $headLen = [int][Math]::Min(1048576, $item.Length)
            $head = New-Object byte[] $headLen
            if ($headLen -gt 0) { [void]$stream.Read($head, 0, $headLen) }

            $tailLen = [int][Math]::Min(2097152, $item.Length)
            $tail = New-Object byte[] $tailLen
            if ($tailLen -gt 0) {
                [void]$stream.Seek(-$tailLen, [IO.SeekOrigin]::End)
                [void]$stream.Read($tail, 0, $tailLen)
            }

            $probe = [Text.Encoding]::ASCII.GetString($head) + [Text.Encoding]::ASCII.GetString($tail)
            $valid = $probe.Contains('ftyp') -and $probe.Contains('moov')
        }
        finally { $stream.Dispose() }

        $script:VideoValidity[$key] = $valid
        return $valid
    }
    catch { return $false }
}

function Get-Library {
    $entries = @()
    if (Test-Path -LiteralPath $LibraryFile) {
        try {
            $data = Get-Content -LiteralPath $LibraryFile -Raw | ConvertFrom-Json
            if ($data.entries) { $entries = @($data.entries) }
        }
        catch { }
    }
    $entries = @($entries | Where-Object { $_.path -and (Test-Path -LiteralPath ([string]$_.path)) })

    # Hide broken/unfinished videos from Installed. They cannot render a cover
    # or play, so listing them only creates blank cards.
    $skippedInvalid = 0
    $playableEntries = New-Object System.Collections.Generic.List[object]
    foreach ($entry in $entries) {
        $entryPath = [string]$entry.path
        if ([string]$entry.type -ne 'scene' -and $entryPath -match '\.(mp4|mov)$' -and
            -not (Test-VideoPlayable $entryPath)) {
            $skippedInvalid++
            continue
        }
        $playableEntries.Add($entry)
    }
    $entries = $playableEntries.ToArray()

    # Add real on-disk sizes so the detail rail can show them after a reload.
    $entries = @($entries | ForEach-Object {
        $entry = $_
        $mb = $null
        try {
            $entryPath = [string]$entry.path
            if ([string]$entry.type -eq 'scene' -or $entryPath -match '\\project\.json$') {
                $folder = if ($entry.folder) { [string]$entry.folder } else { Split-Path -Parent $entryPath }
                $sum = (Get-ChildItem -LiteralPath $folder -Recurse -File -ErrorAction SilentlyContinue |
                    Measure-Object -Property Length -Sum).Sum
                if ($sum) { $mb = [math]::Round($sum / 1MB, 1) }
            }
            elseif (Test-Path -LiteralPath $entryPath -PathType Leaf) {
                $mb = [math]::Round((Get-Item -LiteralPath $entryPath).Length / 1MB, 1)
            }
            elseif (Test-Path -LiteralPath (Join-Path $entryPath 'project.json')) {
                $sum = (Get-ChildItem -LiteralPath $entryPath -Recurse -File -ErrorAction SilentlyContinue |
                    Measure-Object -Property Length -Sum).Sum
                if ($sum) { $mb = [math]::Round($sum / 1MB, 1) }
            }
        }
        catch { }
        if ($null -ne $mb) { $entry | Add-Member -NotePropertyName mb -NotePropertyValue $mb -Force }
        if ([string]$entry.type -ne 'scene' -and $entryPath -match '\.(mp4|webm|mov)$') {
            $entry | Add-Member -NotePropertyName thumb -NotePropertyValue (Get-CoverUrl $entryPath) -Force
        }
        $entry
    })

    $files = New-Object System.Collections.Generic.List[string]
    if (Test-Path -LiteralPath $MyProjects) {
        # The Installed tab must survive a restart and older downloads that were
        # never recorded in library.json. Rebuild entries from disk, keyed by
        # path so real source metadata still wins.
        $known = @{}
        foreach ($entry in $entries) {
            try { $known[[IO.Path]::GetFullPath([string]$entry.path)] = $true } catch { }
        }
        $extra = New-Object System.Collections.Generic.List[object]

        foreach ($file in @(Get-ChildItem -LiteralPath $MyProjects -File -Filter '*.mp4' -ErrorAction SilentlyContinue)) {
            $full = $file.FullName
            if (-not (Test-VideoPlayable $full)) { $skippedInvalid++; continue }
            $files.Add($file.Name)
            if ($known.ContainsKey($full)) { continue }
            $known[$full] = $true
            $title = Format-LibraryTitle ([IO.Path]::GetFileNameWithoutExtension($file.Name))
            if ([string]::IsNullOrWhiteSpace($title)) { $title = $file.Name }
            $extra.Add([pscustomobject]@{
                page        = 'local:file:' + $file.Name.ToLowerInvariant()
                source      = 'local'
                title       = $title
                path        = $full
                folder      = $MyProjects
                type        = 'video'
                thumb       = (Get-CoverUrl $full)
                installedAt = $file.LastWriteTimeUtc.ToString('o')
                mb          = [math]::Round($file.Length / 1MB, 1)
            })
        }

        foreach ($folder in @(Get-ChildItem -LiteralPath $MyProjects -Directory -ErrorAction SilentlyContinue)) {
            $project = Join-Path $folder.FullName 'project.json'
            if (-not (Test-Path -LiteralPath $project)) { continue }
            $files.Add($folder.Name)
            if ($known.ContainsKey($project)) { continue }
            $known[$project] = $true
            $sum = (Get-ChildItem -LiteralPath $folder.FullName -Recurse -File -ErrorAction SilentlyContinue |
                Measure-Object -Property Length -Sum).Sum
            $mb = if ($sum) { [math]::Round($sum / 1MB, 1) } else { $null }
            $extra.Add([pscustomobject]@{
                page        = 'local:scene:' + $folder.Name.ToLowerInvariant()
                source      = 'local'
                title       = $folder.Name
                path        = $project
                folder      = $folder.FullName
                type        = 'scene'
                thumb       = ''
                installedAt = $folder.LastWriteTimeUtc.ToString('o')
                mb          = $mb
            })
        }
        foreach ($added in $extra) { $entries += $added }
    }

    [pscustomobject]@{
        ok             = $true
        entries        = @($entries)
        files          = @($files)
        skippedInvalid = $skippedInvalid
    }
}


function Save-LibraryEntry {
    param($Entry)
    if (-not $Entry -or -not $Entry.path) { return }

    $entries = @()
    if (Test-Path -LiteralPath $LibraryFile) {
        try {
            $data = Get-Content -LiteralPath $LibraryFile -Raw | ConvertFrom-Json
            if ($data.entries) { $entries = @($data.entries) }
        }
        catch { }
    }

    $key = [string]$Entry.page
    $savedPath = [string]$Entry.path
    $entries = @($entries | Where-Object {
        ([string]$_.page -ne $key) -and (-not $savedPath -or ([string]$_.path -ne $savedPath))
    })
    $entries += [pscustomobject]@{
        page        = [string]$Entry.page
        source      = [string]$Entry.source
        title       = [string]$Entry.title
        path        = [string]$Entry.path
        folder      = [string]$Entry.folder
        type        = [string]$Entry.type
        thumb       = [string]$Entry.thumb
        installedAt = (Get-Date).ToUniversalTime().ToString('o')
    }

    $payload = [pscustomobject]@{ version = 1; entries = @($entries) }
    $json = ConvertTo-Json -InputObject $payload -Depth 8
    [IO.File]::WriteAllText($LibraryFile, $json, (New-Object Text.UTF8Encoding($false)))
}

function Get-Preview {
    param([string]$Source, [string]$PageUrl)

    if ($Source -eq 'motionbgs') {
        if ($PageUrl -notmatch '^https://motionbgs\.com/') { throw 'Invalid motionbgs page URL.' }
        $kind = 'video'
        $qualities = @(
            [pscustomobject]@{ value = '2160p'; label = '4K' },
            [pscustomobject]@{ value = '1080p'; label = 'HD' }
        )
        try {
            $page = Invoke-Page $PageUrl
            $m = [regex]::Match($page, 'https?://motionbgs\.com/media/(\d+)/([a-z0-9-]+)\.(?:960x540|1920x1080|3840x2160)\.mp4')
            if ($m.Success) {
                $preview = "https://motionbgs.com/media/$($m.Groups[1].Value)/$($m.Groups[2].Value).960x540.mp4"
            }
            else {
                $preview = [regex]::Match($page, 'https?://motionbgs\.com/media/[^"''\s<>]+\.mp4').Value
            }
            $poster = [regex]::Match($page, 'https?://motionbgs\.com/i/c/[^"''\s<>]+\.(?:jpg|jpeg|png|webp)').Value
            return [pscustomobject]@{
                ok        = $true
                source    = $Source
                page      = $PageUrl
                kind      = $kind
                preview   = $preview
                poster    = $poster
                qualities = @($qualities)
            }
        }
        catch {
            return [pscustomobject]@{
                ok        = $true
                source    = $Source
                page      = $PageUrl
                kind      = $kind
                preview   = ''
                poster    = ''
                qualities = @($qualities)
                warning   = $_.Exception.Message
            }
        }
    }

    if ($Source -eq 'desktophut') {
        if ($PageUrl -notmatch '^https://www\.desktophut\.com/') { throw 'Invalid desktophut page URL.' }
        try {
            $page = Invoke-Page $PageUrl
            $preview = [regex]::Match($page, 'https?://(?:www\.)?desktophut\.com/previews/[^"''\s<>]+\.mp4').Value
            $zip = [regex]::Match($page, 'https?://(?:www\.|media\.)?desktophut\.com/files/[^"''\s<>]+\.zip').Value
            $mp4 = [regex]::Match($page, 'https?://media\.desktophut\.com/files/[^"''\s<>]+\.mp4').Value
            $kind = if ($zip) { 'scene' } elseif ($mp4) { 'video' } else { 'scene' }
            $qualities = if ($kind -eq 'scene') {
                @([pscustomobject]@{ value = 'scene'; label = 'Scene 4K' })
            }
            else {
                @([pscustomobject]@{ value = 'source'; label = 'Original' })
            }
            $poster = [regex]::Match($page, 'https?://(?:www\.)?desktophut\.com/(?:thumbnails|previews|images)/[^"''\s<>]+\.(?:jpg|jpeg|png|webp)').Value
            return [pscustomobject]@{
                ok        = $true
                source    = $Source
                page      = $PageUrl
                kind      = $kind
                preview   = $preview
                poster    = $poster
                qualities = @($qualities)
            }
        }
        catch {
            return [pscustomobject]@{
                ok        = $true
                source    = $Source
                page      = $PageUrl
                kind      = 'scene'
                preview   = ''
                poster    = ''
                qualities = @([pscustomobject]@{ value = 'scene'; label = 'Scene 4K' })
                warning   = $_.Exception.Message
            }
        }
    }

    if ($Source -eq 'moewalls' -or $Source -eq 'wallpaperwaifu') {
        $hostPattern = if ($Source -eq 'moewalls') { '^https://moewalls\.com/' } else { '^https://wallpaperwaifu\.com/' }
        if ($PageUrl -notmatch $hostPattern) { throw "Invalid $Source page URL." }

        $cacheKey = '{0}|{1}' -f $Source, $PageUrl
        $now = Get-Date
        if ($script:PreviewCache.ContainsKey($cacheKey)) {
            $hit = $script:PreviewCache[$cacheKey]
            if (($now - $hit.time).TotalMinutes -lt 10) { return $hit.data }
        }

        $origin    = if ($Source -eq 'moewalls') { 'https://moewalls.com' } else { 'https://wallpaperwaifu.com' }
        $qualities = @([pscustomobject]@{ value = '1080p'; label = 'Full HD' })
        try {
            $page = Invoke-Page $PageUrl -Timeout 20
            $norm = $page -replace '\\/', '/'

            $preview = [regex]::Match($norm, '(?:https?://[^"''\s<>]+)?/wp-content/uploads/preview/\d{4}/[^"''\s<>]+-preview\.webm').Value
            if ($preview -and $preview.StartsWith('/')) { $preview = $origin + $preview }

            $og = [regex]::Match($norm, '<meta[^>]+property="og:image"[^>]*>').Value
            $poster = [regex]::Match($og, 'content="([^"]+)"').Groups[1].Value

            $downloadId = if ($Source -eq 'moewalls') { 'moe-download' } else { 'wf-download' }
            $tagBlock = [regex]::Match($norm, '(?s)<a[^>]*id="' + $downloadId + '"[^>]*>').Value
            $download = [regex]::Match($tagBlock, 'data-url="([^"]+)"').Groups[1].Value

            $tags = @([regex]::Matches($norm, 'rel="tag"[^>]*>([^<]+)<') |
                ForEach-Object { $_.Groups[1].Value.Trim() } |
                Where-Object { $_ -and $_ -notmatch '^\d{3,4}x\d{3,4}$' } |
                Select-Object -Unique -First 3)

            $data = [pscustomobject]@{
                ok        = $true
                source    = $Source
                page      = $PageUrl
                kind      = 'webm'
                preview   = $preview
                poster    = $poster
                qualities = @($qualities)
                tags      = @($tags)
                size      = $null
                download  = $download
            }
        }
        catch {
            $data = [pscustomobject]@{
                ok        = $true
                source    = $Source
                page      = $PageUrl
                kind      = 'webm'
                preview   = ''
                poster    = ''
                qualities = @($qualities)
                tags      = @()
                size      = $null
                warning   = $_.Exception.Message
            }
        }
        $script:PreviewCache[$cacheKey] = @{ time = $now; data = $data }
        return $data
    }

    throw "Unknown source: $Source"
}

# ---------------------------------------------------------------- thumbnails

$script:PreviewCache = @{}

function Send-Thumb {
    param($Context, [string]$Url)

    if ([string]::IsNullOrWhiteSpace($Url)) { throw 'Missing image URL.' }

    $allowed = @(
        'https://motionbgs.com/',
        'https://www.desktophut.com/',
        'https://media.desktophut.com/',
        'https://moewalls.com/',
        'https://wallpaperwaifu.com/'
    )
    $ok = $false
    foreach ($prefix in $allowed) {
        if ($Url.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { $ok = $true; break }
    }
    if (-not $ok) { throw 'Image host not allowed.' }

    $referer = 'https://motionbgs.com/'
    if ($Url -match 'desktophut') { $referer = 'https://www.desktophut.com/' }
    elseif ($Url -match 'moewalls') { $referer = 'https://moewalls.com/' }
    elseif ($Url -match 'wallpaperwaifu') { $referer = 'https://wallpaperwaifu.com/' }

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

    $now = Get-Date
    $cached = $script:DesktophutToken
    $session = $null
    $token = ''
    if ($cached -and (($now - $cached.time).TotalMinutes -lt 8)) {
        $session = $cached.session
        $token = $cached.token
    }
    else {
        $session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
        $landing = Invoke-Page 'https://www.desktophut.com/' -Session $session
        $token   = [regex]::Match($landing, 'name="_token" value="([^"]+)"').Groups[1].Value
        if (-not $token) { throw 'could not obtain search token' }
        $script:DesktophutToken = @{ time = $now; session = $session; token = $token }
    }

    $p = @{
        Uri             = 'https://www.desktophut.com/search'
        Method          = 'Post'
        Body            = @{ _token = $token; term = $Query }
        UseBasicParsing = $true
        WebSession      = $session
        Headers         = @{ 'User-Agent' = $UA }
        TimeoutSec      = 45
    }
    try {
        ConvertFrom-Desktophut ((Invoke-WebRequest @p).Content)
    }
    catch {
        # A stale token returns 419; drop it and retry once with a fresh one.
        $script:DesktophutToken = $null
        $session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
        $landing = Invoke-Page 'https://www.desktophut.com/' -Session $session
        $token   = [regex]::Match($landing, 'name="_token" value="([^"]+)"').Groups[1].Value
        if (-not $token) { throw }
        $script:DesktophutToken = @{ time = Get-Date; session = $session; token = $token }
        $p.Body = @{ _token = $token; term = $Query }
        $p.WebSession = $session
        ConvertFrom-Desktophut ((Invoke-WebRequest @p).Content)
    }
}

function Get-DesktophutSearchPage {
    param([string]$Query, [int]$Page)
    $q = [Uri]::EscapeDataString($Query)
    $url = "https://www.desktophut.com/search?q=$q" + $(if ($Page -gt 1) { "&page=$Page" } else { '' })
    $items = @(ConvertFrom-Desktophut (Invoke-Page $url))
    if ($items.Count -eq 0 -and $Page -eq 1) {
        # GET search occasionally returns an empty shell page; POST search needs a token.
        $items = @(Search-Desktophut $Query)
    }
    $items
}

function Get-DesktophutPopular {
    ConvertFrom-Desktophut (Invoke-Page 'https://www.desktophut.com/popular-live-wallpapers')
}

function Get-MotionBgsTagPage {
    param([string]$Tag, [int]$Page)
    $url = "https://motionbgs.com/tag:$Tag/$Page/"
    ConvertFrom-MotionBgs (Invoke-Page $url)
}

function Get-DesktophutPopularPage {
    param([int]$Page)
    $url = "https://www.desktophut.com/popular-live-wallpapers?page=$Page"
    ConvertFrom-Desktophut (Invoke-Page $url)
}

function Get-DesktophutTagPage {
    param([string]$Tag, [int]$Page)
    $url = "https://www.desktophut.com/tag/$Tag" + $(if ($Page -gt 1) { "?page=$Page" } else { '' })
    ConvertFrom-Desktophut (Invoke-Page $url)
}

function ConvertFrom-MoeWalls {
    param([string]$Html)

    $seen    = @{}
    $results = New-Object System.Collections.Generic.List[object]

    foreach ($m in [regex]::Matches($html, '(?s)<article[^>]*class="[^"]*entry-tpl-grid[^"]*"[^>]*>(.*?)</article>')) {
        $block = $m.Groups[1].Value
        $href  = [regex]::Match($block, 'href="(https://moewalls\.com/[^"]+)"').Groups[1].Value
        if (-not $href -or $href -match '/page/\d+/?$') { continue }
        if ($seen.ContainsKey($href)) { continue }
        $title = [regex]::Match($block, 'title="([^"]+)"').Groups[1].Value
        if (-not $title) { continue }
        $seen[$href] = $true
        $img = [regex]::Match($block, '(?:src|data-src)="([^"]+\.(?:jpg|jpeg|png|webp))"').Groups[1].Value
        if (-not $img) { continue }
        if ($img.StartsWith('/')) { $img = 'https://moewalls.com' + $img }
        $results.Add([pscustomobject]@{
            source = 'moewalls'
            title  = $title.Trim()
            page   = $href
            thumb  = $img
            kind   = 'video'
        })
    }
    $results
}

function ConvertFrom-WallpaperWaifu {
    param([string]$Html)

    $seen    = @{}
    $results = New-Object System.Collections.Generic.List[object]

    foreach ($m in [regex]::Matches($html, '(?s)<article[^>]*class="[^"]*wall-grid-item[^"]*"[^>]*>(.*?)</article>')) {
        $block = $m.Groups[1].Value
        $href  = [regex]::Match($block, 'href="(https://wallpaperwaifu\.com/[^"]+)"').Groups[1].Value
        if (-not $href -or $href -match '/page/\d+/?$') { continue }
        if ($seen.ContainsKey($href)) { continue }
        $title = [regex]::Match($block, 'title="([^"]+)"').Groups[1].Value
        if (-not $title) { continue }
        $seen[$href] = $true
        $img = [regex]::Match($block, '(?:src|data-src)="([^"]+\.(?:jpg|jpeg|png|webp))"').Groups[1].Value
        if (-not $img) { continue }
        if ($img.StartsWith('/')) { $img = 'https://wallpaperwaifu.com' + $img }
        $results.Add([pscustomobject]@{
            source = 'wallpaperwaifu'
            title  = $title.Trim()
            page   = $href
            thumb  = $img
            kind   = 'video'
        })
    }
    $results
}

function Get-MoeWallsSearchPage {
    param([string]$Query, [int]$Page)
    $q = [Uri]::EscapeDataString($Query)
    if ($Page -le 1) { $url = "https://moewalls.com/?s=$q" }
    else { $url = "https://moewalls.com/page/$Page/?s=$q" }
    ConvertFrom-MoeWalls (Invoke-Page $url -Timeout 8)
}

function Get-WaifuSearchPage {
    param([string]$Query, [int]$Page)
    $q = [Uri]::EscapeDataString($Query)
    if ($Page -le 1) { $url = "https://wallpaperwaifu.com/?s=$q" }
    else { $url = "https://wallpaperwaifu.com/page/$Page/?s=$q" }
    ConvertFrom-WallpaperWaifu (Invoke-Page $url -Timeout 8)
}

function Get-MoeWallsHome {
    ConvertFrom-MoeWalls (Invoke-Page 'https://moewalls.com/' -Timeout 8)
}

function Get-WaifuHome {
    ConvertFrom-WallpaperWaifu (Invoke-Page 'https://wallpaperwaifu.com/' -Timeout 8)
}

function Get-MoeWallsCategoryPage {
    param([string]$Slug, [int]$Page)
    if ($Page -le 1) { $url = "https://moewalls.com/$Slug/" }
    else { $url = "https://moewalls.com/$Slug/page/$Page/" }
    ConvertFrom-MoeWalls (Invoke-Page $url -Timeout 8)
}

function Get-WaifuCategoryPage {
    param([string]$Slug, [int]$Page)
    # Category archives only expose page 1; deeper waifu pages are site-wide.
    if ($Page -le 1) { $url = "https://wallpaperwaifu.com/$Slug/" }
    else { $url = "https://wallpaperwaifu.com/page/$Page/" }
    ConvertFrom-WallpaperWaifu (Invoke-Page $url -Timeout 8)
}

function Get-FeedKey {
    param([string]$Url)
    if (-not $Url) { return '' }
    $key = $Url.Trim().ToLowerInvariant()
    $key = $key -replace '^https?://', ''
    $key = $key -replace '^www\.', ''
    $key = $key -replace '[?#].*$', ''
    return $key.TrimEnd('/')
}

function Get-FeedTitleKey {
    param([string]$Title)
    if (-not $Title) { return '' }
    $key = $Title.Trim().ToLowerInvariant()
    $key = $key -replace '\.(mp4|webm|mov)$', ''
    $key = $key -replace '\b(live|animated)\s+wallpaper\b', ''
    $key = $key -replace '[^a-z0-9]+', ' '
    $key = $key.Trim()
    if ($key.Length -lt 6) { return '' }
    return $key
}

function Get-ParallelPages {
    param([hashtable]$Urls, [int]$Timeout = 20)

    Add-Type -AssemblyName System.Net.Http -ErrorAction SilentlyContinue
    $out = @{}
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.AllowAutoRedirect = $true
    $handler.AutomaticDecompression = [System.Net.DecompressionMethods]::GZip -bor [System.Net.DecompressionMethods]::Deflate
    $client = New-Object System.Net.Http.HttpClient($handler)
    $client.Timeout = [TimeSpan]::FromSeconds($Timeout)
    $client.DefaultRequestHeaders.UserAgent.ParseAdd($UA)

    $tasks = @{}
    foreach ($key in $Urls.Keys) {
        try {
            $tasks[$key] = $client.GetStringAsync([string]$Urls[$key])
        }
        catch {
            $out[$key] = @{ ok = $false; error = $_.Exception.GetBaseException().Message }
        }
    }
    foreach ($key in @($tasks.Keys)) {
        try {
            $out[$key] = @{ ok = $true; content = $tasks[$key].Result }
        }
        catch {
            $out[$key] = @{ ok = $false; error = $_.Exception.GetBaseException().Message }
        }
    }

    $client.Dispose()
    $out
}

function Set-WarmPages {
    param([hashtable]$Urls)
    if (-not $Urls -or $Urls.Count -eq 0) { return }
    $pages = Get-ParallelPages $Urls
    foreach ($key in $pages.Keys) {
        if (-not $pages[$key].ok -or -not $Urls.ContainsKey($key)) { continue }
        $url = [string]$Urls[$key]
        $entry = @{ time = Get-Date; content = $pages[$key].content }
        $script:WarmPages[$url] = $entry
        $script:WarmPages[$url.TrimEnd('/')] = $entry
        $script:WarmPages[$url.TrimEnd('/') + '/'] = $entry
    }
}

function Merge-ManyFeeds {
    param([object[]]$Feeds, [int]$Limit = 80)
    $out  = New-Object System.Collections.Generic.List[object]
    $seen = @{}
    $max  = 0
    foreach ($feed in $Feeds) { if ($feed.Count -gt $max) { $max = $feed.Count } }
    for ($i = 0; $i -lt $max -and $out.Count -lt $Limit; $i++) {
        foreach ($feed in $Feeds) {
            if ($i -ge $feed.Count -or $out.Count -ge $Limit) { continue }
            $url = Get-FeedKey ([string]$feed[$i].page)
            $title = Get-FeedTitleKey ([string]$feed[$i].title)
            if ($url -and $seen.ContainsKey('u:' + $url)) { continue }
            if ($title -and $seen.ContainsKey('t:' + $title)) { continue }
            if ($url) { $seen['u:' + $url] = $true }
            if ($title) { $seen['t:' + $title] = $true }
            $out.Add($feed[$i])
        }
    }
    $out
}

function Get-SearchFeed {
    param([string]$Query, [int]$Page = 1, [string[]]$Sources = @())

    if ($Page -lt 1) { $Page = 1 }
    if ($Page -gt 100) { $Page = 100 }

    $all    = ($Sources -contains 'all')
    $errors = New-Object System.Collections.Generic.List[string]
    $motion = @()
    $hut    = @()
    $moe    = @()
    $waifu  = @()

    # Warm all safe GET pages in parallel; DesktopHut page 1 uses a
    # session-bound token POST, so only its later GET pages are warmed.
    $warmUrls = @{}
    if (-not $all -or $Page -eq 1) {
        $warmUrls.motion = 'https://motionbgs.com/search?q=' + [Uri]::EscapeDataString($Query)
    }
    if ($Page -gt 1) {
        $warmUrls.desktop = 'https://www.desktophut.com/search?q=' + [Uri]::EscapeDataString($Query) + "&page=$Page"
    }
    else {
        $warmUrls.desktop = 'https://www.desktophut.com/search?q=' + [Uri]::EscapeDataString($Query)
    }
    if ($all) {
        $wq = [Uri]::EscapeDataString($Query)
        if ($Page -le 1) {
            $warmUrls.moe   = "https://moewalls.com/?s=$wq"
            $warmUrls.waifu = "https://wallpaperwaifu.com/?s=$wq"
        }
        else {
            $warmUrls.moe   = "https://moewalls.com/page/$Page/?s=$wq"
            $warmUrls.waifu = "https://wallpaperwaifu.com/page/$Page/?s=$wq"
        }
    }
    if ($warmUrls.Count -gt 0) { Set-WarmPages $warmUrls }

    if (-not $all -or $Page -eq 1) {
        try { $motion = @(Search-MotionBgs $Query) } catch { $errors.Add("motionbgs: $($_.Exception.Message)") }
        $motion = @($motion | Select-Object -First 20)
    }
    try {
        if ($Page -eq 1) { $hut = @(Get-DesktophutSearchPage $Query 1) }
        else { $hut = @(Get-DesktophutSearchPage $Query $Page) }
    }
    catch { $errors.Add("desktophut: $($_.Exception.Message)") }
    $hut = @($hut | Select-Object -First 16)

    if ($all) {
        try { $moe = @(Get-MoeWallsSearchPage $Query $Page) } catch { $errors.Add("moewalls: $($_.Exception.Message)") }
        $moe = @($moe | Select-Object -First 16)
        try { $waifu = @(Get-WaifuSearchPage $Query $Page) } catch { $errors.Add("wallpaperwaifu: $($_.Exception.Message)") }
        $waifu = @($waifu | Select-Object -First 24)

        $results = @(Merge-ManyFeeds @($motion, $hut, $moe, $waifu) 76)
        if ($results.Count -eq 0 -and $errors.Count -gt 0) { throw ($errors -join ' | ') }
        return [pscustomobject]@{
            results = @($results)
            errors  = @($errors)
            page    = $Page
            hasMore = (($hut.Count -ge 12) -or ($moe.Count -ge 12) -or ($waifu.Count -ge 12))
            sources = @('motionbgs', 'desktophut', 'moewalls', 'wallpaperwaifu')
        }
    }

    $results = @(Merge-Feeds $motion $hut 40)
    if ($results.Count -eq 0 -and $errors.Count -gt 0) { throw ($errors -join ' | ') }
    return [pscustomobject]@{
        results = @($results)
        errors  = @($errors)
        page    = $Page
        hasMore = ($hut.Count -ge 12)
        sources = @('motionbgs', 'desktophut')
    }
}

# ---------------------------------------------------------------- discover

$script:DiscoverCache = @{}
# URLs already served on earlier pages, so a later page never repeats them.
$script:DiscoverPageUrls = @{}

function Merge-Feeds {
    param($First, $Second, [int]$Limit = 40)
    $out = New-Object System.Collections.Generic.List[object]
    $seen = @{}
    $i = 0
    while ($out.Count -lt $Limit -and ($i -lt $First.Count -or $i -lt $Second.Count)) {
        foreach ($feed in @($First, $Second)) {
            if ($i -ge $feed.Count -or $out.Count -ge $Limit) { continue }
            $item = $feed[$i]
            $u = 'u:' + (Get-FeedKey ([string]$item.page))
            $t = 't:' + (Get-FeedTitleKey ([string]$item.title))
            if ($seen.ContainsKey($u) -or ($t -ne 't:' -and $seen.ContainsKey($t))) { continue }
            $seen[$u] = $true
            if ($t -ne 't:') { $seen[$t] = $true }
            $out.Add($item)
        }
        $i++
    }
    $out
}

function Get-DiscoverFeed {
    param([string]$Topic = 'trending', [int]$Page = 1, [switch]$Fresh, [string[]]$Sources = @())

    $key  = $Topic.ToLowerInvariant()
    $all  = ($Sources -contains 'all')
    $scope = if ($all) { 'all' } else { 'legacy' }
    if ($Page -lt 1) { $Page = 1 }
    if ($Page -gt 100) { $Page = 100 }
    $cacheKey = '{0}|{1}|{2}' -f $key, $Page, $scope
    $now = Get-Date

    if (-not $Fresh -and $script:DiscoverCache.ContainsKey($cacheKey)) {
        $hit = $script:DiscoverCache[$cacheKey]
        if (($now - $hit.time).TotalMinutes -lt 10) { return $hit.data }
    }

    $errors  = New-Object System.Collections.Generic.List[string]
    $motion  = @()
    $desktop = @()

    $tags = @('anime', 'games', 'nature', 'cars', 'space', 'cyberpunk')

    # Pre-fetch every GET-based source page in parallel, then let the
    # existing sequential source functions read the HTML from warm cache.
    $warmUrls = @{}
    if ($key -eq 'trending') {
        if ($Page -eq 1) {
            $warmUrls.motion  = 'https://motionbgs.com/'
            $warmUrls.desktop = 'https://www.desktophut.com/popular-live-wallpapers'
            if ($all) {
                $warmUrls.moe   = 'https://moewalls.com/'
                $warmUrls.waifu = 'https://wallpaperwaifu.com/'
            }
        }
        else {
            $wTag = $tags[($Page - 2) % $tags.Count]
            $wTagPage = [math]::Floor(($Page - 2) / $tags.Count) + 2
            $wMotionTag = if ($wTag -eq 'cars') { 'car' } else { $wTag }
            $warmUrls.motion  = "https://motionbgs.com/tag:$wMotionTag/$wTagPage/"
            $warmUrls.desktop = "https://www.desktophut.com/popular-live-wallpapers?page=$Page"
            if ($all) {
                $wHelperTags = @('anime', 'games', 'movies', 'fantasy')
                $wCat = $wHelperTags[($Page - 2) % $wHelperTags.Count]
                $wCatPage = [math]::Floor(($Page - 2) / $wHelperTags.Count) + 2
                $warmUrls.moe   = "https://moewalls.com/$wCat/page/$wCatPage/"
                $warmUrls.waifu = "https://wallpaperwaifu.com/page/$wCatPage/"
            }
        }
    }
    else {
        $wHutTagMap = @{
            anime = 'anime'; games = 'games'; nature = 'nature'; cars = 'car';
            space = 'space'; movies = 'movie'; cyberpunk = 'cyberpunk'
        }
        $wMotionTagMap = @{
            anime = 'anime'; games = 'games'; nature = 'nature'; cars = 'car';
            space = 'space'; movies = ''; cyberpunk = 'cyberpunk'
        }
        $wHutTag = if ($wHutTagMap.ContainsKey($key)) { $wHutTagMap[$key] } else { $key }
        $wMotionTag = if ($wMotionTagMap.ContainsKey($key)) { $wMotionTagMap[$key] } else { $key }
        if ($Page -eq 1) {
            $wSearchMap = @{
                anime = 'anime'; games = 'game'; nature = 'nature'; cars = 'car';
                space = 'space'; movies = 'movie'; cyberpunk = 'cyberpunk'
            }
            $wQuery = if ($wSearchMap.ContainsKey($key)) { $wSearchMap[$key] } else { $key }
            $wq = [Uri]::EscapeDataString($wQuery)
            $warmUrls.motion = 'https://motionbgs.com/search?q=' + $wq
            $warmUrls.desktop = 'https://www.desktophut.com/search?q=' + $wq
            if ($all) {
                $warmUrls.moe   = "https://moewalls.com/?s=$wq"
                $warmUrls.waifu = "https://wallpaperwaifu.com/?s=$wq"
            }
        }
        else {
            if ($wMotionTag) { $warmUrls.motion = "https://motionbgs.com/tag:$wMotionTag/$Page/" }
            $warmUrls.desktop = "https://www.desktophut.com/tag/$wHutTag`?page=$Page"
            if ($all) {
                $wCatTopics = @('anime', 'games', 'movies')
                if ($wCatTopics -contains $key) {
                    $warmUrls.moe   = "https://moewalls.com/$key/page/$Page/"
                    $warmUrls.waifu = "https://wallpaperwaifu.com/page/$Page/"
                }
                else {
                    $wQueryMap = @{
                        anime = 'anime'; games = 'game'; nature = 'nature'; cars = 'car';
                        space = 'space'; movies = 'movie'; cyberpunk = 'cyberpunk'
                    }
                    $wQuery = if ($wQueryMap.ContainsKey($key)) { $wQueryMap[$key] } else { $key }
                    $wq = [Uri]::EscapeDataString($wQuery)
                    $warmUrls.moe   = "https://moewalls.com/page/$Page/?s=$wq"
                    $warmUrls.waifu = "https://wallpaperwaifu.com/page/$Page/?s=$wq"
                }
            }
        }
    }
    if ($warmUrls.Count -gt 0) { Set-WarmPages $warmUrls }

    if ($key -eq 'trending') {
        if ($Page -eq 1) {
            try { $motion  = @(Get-MotionBgsHome) }       catch { $errors.Add("motionbgs: $($_.Exception.Message)") }
            try { $desktop = @(Get-DesktophutPopular) }   catch { $errors.Add("desktophut: $($_.Exception.Message)") }
            $motion  = @($motion  | Select-Object -First 26)
            $desktop = @($desktop | Select-Object -First 14)
        }
        else {
            $tag = $tags[($Page - 2) % $tags.Count]
            $tagPage = [math]::Floor(($Page - 2) / $tags.Count) + 2
            $motionTag = if ($tag -eq 'cars') { 'car' } else { $tag }
            try { $motion  = @(Get-MotionBgsTagPage $motionTag $tagPage) } catch { $errors.Add("motionbgs: $($_.Exception.Message)") }
            try { $desktop = @(Get-DesktophutPopularPage $Page) }       catch { $errors.Add("desktophut: $($_.Exception.Message)") }
        }
    }
    else {
        $hutTagMap = @{
            anime = 'anime'; games = 'games'; nature = 'nature'; cars = 'car';
            space = 'space'; movies = 'movie'; cyberpunk = 'cyberpunk'
        }
        $motionTagMap = @{
            anime = 'anime'; games = 'games'; nature = 'nature'; cars = 'car';
            space = 'space'; movies = ''; cyberpunk = 'cyberpunk'
        }
        $hutTag = if ($hutTagMap.ContainsKey($key)) { $hutTagMap[$key] } else { $key }
        $motionTag = if ($motionTagMap.ContainsKey($key)) { $motionTagMap[$key] } else { $key }

        if ($Page -eq 1) {
            $searchMap = @{
                anime = 'anime'; games = 'game'; nature = 'nature'; cars = 'car';
                space = 'space'; movies = 'movie'; cyberpunk = 'cyberpunk'
            }
            $query = if ($searchMap.ContainsKey($key)) { $searchMap[$key] } else { $key }
            try { $motion  = @(Search-MotionBgs $query) } catch { $errors.Add("motionbgs: $($_.Exception.Message)") }
            try { $desktop = @(Get-DesktophutSearchPage $query 1) } catch { $errors.Add("desktophut: $($_.Exception.Message)") }
            $motion  = @($motion  | Select-Object -First 20)
            $desktop = @($desktop | Select-Object -First 16)
        }
        else {
            if ($motionTag) {
                try { $motion = @(Get-MotionBgsTagPage $motionTag $Page) } catch { $errors.Add("motionbgs: $($_.Exception.Message)") }
            }
            try { $desktop = @(Get-DesktophutTagPage $hutTag $Page) } catch { $errors.Add("desktophut: $($_.Exception.Message)") }
        }
    }

    $moe   = @()
    $waifu = @()
    if ($all) {
        $helperCat = $null
        $helperPage = $Page
        $helperQuery = $null
        if ($key -eq 'trending') {
            if ($Page -gt 1) {
                $helperTags = @('anime', 'games', 'movies', 'fantasy')
                $helperCat = $helperTags[($Page - 2) % $helperTags.Count]
                $helperPage = [math]::Floor(($Page - 2) / $helperTags.Count) + 2
            }
        }
        else {
            $catTopics = @('anime', 'games', 'movies')
            if ($catTopics -contains $key) { $helperCat = $key }
            else {
                $queryMap = @{
                    anime = 'anime'; games = 'game'; nature = 'nature'; cars = 'car';
                    space = 'space'; movies = 'movie'; cyberpunk = 'cyberpunk'
                }
                $helperQuery = if ($queryMap.ContainsKey($key)) { $queryMap[$key] } else { $key }
            }
        }

        try {
            if ($key -eq 'trending' -and $Page -eq 1) { $moe = @(Get-MoeWallsHome) }
            elseif ($helperCat) { $moe = @(Get-MoeWallsCategoryPage $helperCat $helperPage) }
            else { $moe = @(Get-MoeWallsSearchPage $helperQuery $helperPage) }
        }
        catch { $errors.Add("moewalls: $($_.Exception.Message)") }
        $moe = @($moe | Select-Object -First 16)

        try {
            if ($key -eq 'trending' -and $Page -eq 1) { $waifu = @(Get-WaifuHome) }
            elseif ($helperCat) { $waifu = @(Get-WaifuCategoryPage $helperCat $helperPage) }
            else { $waifu = @(Get-WaifuSearchPage $helperQuery $helperPage) }
        }
        catch { $errors.Add("wallpaperwaifu: $($_.Exception.Message)") }
        $waifu = @($waifu | Select-Object -First 24)
    }

    $merged = if ($all) { @(Merge-ManyFeeds @($motion, $desktop, $moe, $waifu) 80) }
              else { @(Merge-Feeds $motion $desktop 40) }
    if ($Page -gt 1) {
        $priorUrls = @{}
        for ($p = 1; $p -lt $Page; $p++) {
            $priorKey = '{0}|{1}|{2}' -f $key, $p, $scope
            if ($script:DiscoverPageUrls.ContainsKey($priorKey)) {
                foreach ($url in $script:DiscoverPageUrls[$priorKey]) { $priorUrls[$url] = $true }
            }
        }
        if ($priorUrls.Count -gt 0) {
            $merged = @($merged | Where-Object {
                $raw = [string]$_.page
                $canon = Get-FeedKey $raw
                $titleKey = Get-FeedTitleKey ([string]$_.title)
                -not $priorUrls.ContainsKey($raw) -and
                -not $priorUrls.ContainsKey($canon) -and
                (-not $titleKey -or -not $priorUrls.ContainsKey('t:' + $titleKey))
            })
        }
    }
    $script:DiscoverPageUrls[$cacheKey] = @($merged | ForEach-Object {
        [string]$_.page
        Get-FeedKey ([string]$_.page)
        $titleKey = Get-FeedTitleKey ([string]$_.title)
        if ($titleKey) { 't:' + $titleKey }
    })
    $feedCount = $motion.Count + $desktop.Count + $moe.Count + $waifu.Count
    $hasMore = ($feedCount -ge 20)
    $sourceNames = if ($all) { @('motionbgs', 'desktophut', 'moewalls', 'wallpaperwaifu') } else { @('motionbgs', 'desktophut') }

    $data = [pscustomobject]@{
        topic   = $key
        page    = $Page
        hasMore = $hasMore
        results = @($merged)
        errors  = @($errors)
        sources = @($sourceNames)
    }
    $script:DiscoverCache[$cacheKey] = @{ time = $now; data = $data }
    $data
}

# ---------------------------------------------------------------- download

function Get-DesktopHutProjectType {
    param([string]$ProjectFile)
    try {
        $project = Get-Content -LiteralPath $ProjectFile -Raw | ConvertFrom-Json
        if ($project.type -eq 'web' -or ((-not $project.type) -and $project.file -eq 'index.html')) {
            return 'web'
        }
    }
    catch { }
    return 'scene'
}

function Install-DesktophutScene {
    param(
        [string]$ZipUrl,
        [string]$Title,
        [string]$PageUrl,
        [string]$Fallback
    )

    $safe = Get-SafeName $Title $Fallback
    $dest = Join-Path $MyProjects $safe
    $n = 2
    while (Test-Path -LiteralPath $dest) {
        $existingProject = Join-Path $dest 'project.json'
        if (Test-Path -LiteralPath $existingProject) {
            $bytes = (Get-ChildItem -LiteralPath $dest -Recurse -File -ErrorAction SilentlyContinue |
                Measure-Object -Property Length -Sum).Sum
            return [pscustomobject]@{
                path     = $existingProject
                folder   = $dest
                name     = (Split-Path -Leaf $dest)
                title    = $safe
                type     = (Get-DesktopHutProjectType $existingProject)
                bytes    = $bytes
                existing = $true
                source   = 'desktophut'
                page     = $PageUrl
            }
        }
        $dest = Join-Path $MyProjects ("$safe ($n)")
        $n++
    }

    $tmpRoot = Join-Path ([IO.Path]::GetTempPath()) ('wf-scene-' + [guid]::NewGuid().ToString('N'))
    $tmpZip = $tmpRoot + '.zip'
    New-Item -ItemType Directory -Path $tmpRoot -Force | Out-Null
    try {
        Invoke-WebRequest -Uri $ZipUrl -OutFile $tmpZip -UseBasicParsing -Headers @{ 'User-Agent' = $UA } -TimeoutSec 600 | Out-Null
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory($tmpZip, $tmpRoot)

        $projectFile = Get-ChildItem -LiteralPath $tmpRoot -Recurse -File -Filter 'project.json' -ErrorAction SilentlyContinue |
            Select-Object -First 1
        $indexFile = Get-ChildItem -LiteralPath $tmpRoot -Recurse -File -Filter 'index.html' -ErrorAction SilentlyContinue |
            Select-Object -First 1

        $isWeb = $false
        if ($projectFile) {
            $srcDir = $projectFile.DirectoryName
            if (Test-Path -LiteralPath (Join-Path $srcDir 'scene.pkg')) {
                $isWeb = $false
            }
            elseif (Test-Path -LiteralPath (Join-Path $srcDir 'index.html')) {
                $isWeb = $true
            }
            else {
                throw 'The DesktopHut package has no scene.pkg or index.html.'
            }
        }
        elseif ($indexFile) {
            $srcDir = $indexFile.DirectoryName
            $isWeb = $true
        }
        else {
            throw 'The DesktopHut package has no project.json or index.html.'
        }

        New-Item -ItemType Directory -Path $dest -Force | Out-Null
        Copy-Item -Path (Join-Path $srcDir '*') -Destination $dest -Recurse -Force

        $previewName = 'preview.jpg'
        if ($isWeb) {
            $previewName = ''
            foreach ($candidate in @('preview.jpg', 'preview.png', 'preview.gif', 'preview.webp', 'original-preview.jpg', 'thumbnail.jpg', 'thumbnail.png')) {
                if (Test-Path -LiteralPath (Join-Path $dest $candidate)) {
                    $previewName = $candidate
                    break
                }
            }
            if (-not $previewName) {
                $image = Get-ChildItem -LiteralPath $dest -Recurse -File -ErrorAction SilentlyContinue |
                    Where-Object { $_.Extension -match '^\.(jpe?g|png|gif|webp)$' } |
                    Sort-Object Length -Descending |
                    Select-Object -First 1
                if ($image) {
                    $ext = $image.Extension.ToLowerInvariant()
                    if ($ext -eq '.png') { $previewName = 'preview.png' }
                    elseif ($ext -eq '.gif') { $previewName = 'preview.gif' }
                    elseif ($ext -eq '.webp') { $previewName = 'preview.webp' }
                    else { $previewName = 'preview.jpg' }
                    $previewDest = Join-Path $dest $previewName
                    if ($image.FullName -ne $previewDest) {
                        Copy-Item -LiteralPath $image.FullName -Destination $previewDest -Force
                    }
                }
                else {
                    $previewName = 'preview.jpg'
                }
            }
        }
        else {
            $previewDest = Join-Path $dest 'preview.jpg'
            if (-not (Test-Path -LiteralPath $previewDest)) {
                $copied = $false
                foreach ($candidate in @('original-preview.jpg', 'thumbnail.jpg')) {
                    $sourcePreview = Join-Path $dest $candidate
                    if (Test-Path -LiteralPath $sourcePreview) {
                        Copy-Item -LiteralPath $sourcePreview -Destination $previewDest -Force
                        $copied = $true
                        break
                    }
                }
                if (-not $copied) {
                    foreach ($candidate in @('preview.png', 'thumbnail.png')) {
                        $sourcePreview = Join-Path $dest $candidate
                        if (Test-Path -LiteralPath $sourcePreview) {
                            if ($candidate -eq 'thumbnail.png') {
                                Copy-Item -LiteralPath $sourcePreview -Destination (Join-Path $dest 'preview.png') -Force
                            }
                            $previewName = 'preview.png'
                            break
                        }
                    }
                }
            }
        }

        $projectPath = Join-Path $dest 'project.json'
        if ($isWeb) {
            if (Test-Path -LiteralPath $projectPath) {
                $project = Get-Content -LiteralPath $projectPath -Raw | ConvertFrom-Json
            }
            else {
                $project = [pscustomobject]@{
                    contentrating = 'Everyone'
                    description   = 'Imported from DesktopHut.'
                    file          = 'index.html'
                    preview       = $previewName
                    title         = $safe
                    type          = 'web'
                }
            }
            $project | Add-Member -NotePropertyName title -NotePropertyValue $safe -Force
            $project | Add-Member -NotePropertyName preview -NotePropertyValue $previewName -Force
            $project | Add-Member -NotePropertyName type -NotePropertyValue 'web' -Force
            $project | Add-Member -NotePropertyName file -NotePropertyValue 'index.html' -Force
        }
        else {
            $project = Get-Content -LiteralPath $projectPath -Raw | ConvertFrom-Json
            $project | Add-Member -NotePropertyName title -NotePropertyValue $safe -Force
            $project | Add-Member -NotePropertyName preview -NotePropertyValue $previewName -Force
            if (-not $project.file) {
                $project | Add-Member -NotePropertyName file -NotePropertyValue 'scene.json' -Force
            }
        }
        $projectJson = ConvertTo-Json -InputObject $project -Depth 10
        [IO.File]::WriteAllText($projectPath, $projectJson, (New-Object Text.UTF8Encoding($false)))

        $bytes = (Get-ChildItem -LiteralPath $dest -Recurse -File -ErrorAction SilentlyContinue |
            Measure-Object -Property Length -Sum).Sum
        $finalType = 'scene'
        if ($isWeb) { $finalType = 'web' }
        return [pscustomobject]@{
            path     = $projectPath
            folder   = $dest
            name     = (Split-Path -Leaf $dest)
            title    = $safe
            type     = $finalType
            bytes    = $bytes
            existing = $false
            source   = 'desktophut'
            page     = $PageUrl
        }
    }
    finally {
        Remove-Item -LiteralPath $tmpRoot -Recurse -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $tmpZip -Force -ErrorAction SilentlyContinue
    }
}

function Save-Wallpaper {
    param(
        [string]$Source,
        [string]$PageUrl,
        [string]$Title,
        [string]$Quality,
        [string]$Thumb
    )

    $fallback = [regex]::Match($PageUrl, '/([^/]+)/?$').Groups[1].Value
    $dlHeaders = @{ 'User-Agent' = $UA }
    $ws = $null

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
        $zip = [regex]::Match($page, 'https?://(?:www\.|media\.)?desktophut\.com/files/[^"''\s<>]+\.zip').Value
        if ($zip) {
            $scene = Install-DesktophutScene -ZipUrl $zip -Title $Title -PageUrl $PageUrl -Fallback $fallback
            $scene | Add-Member -NotePropertyName thumb -NotePropertyValue $Thumb -Force
            Save-LibraryEntry $scene
            return $scene
        }
        $url = [regex]::Match($page, 'https?://media\.desktophut\.com/files/[^"''\s<>]+\.mp4').Value
        if (-not $url) { throw 'This item has no downloadable video or scene package on desktophut.' }
    }
    elseif ($Source -eq 'moewalls') {
        if ($PageUrl -notmatch '^https://moewalls\.com/') { throw 'Invalid moewalls page URL.' }
        $page = Invoke-Page $PageUrl
        $tagBlock = [regex]::Match($page, '(?s)<a[^>]*id="moe-download"[^>]*>').Value
        $token = [regex]::Match($tagBlock, 'data-url="([^"]+)"').Groups[1].Value
        if (-not $token) { throw 'This item has no download token on moewalls.' }
        $url = "https://go.moewalls.com/download.php?video=$token"
        $dlHeaders = @{ 'User-Agent' = $UA; 'Referer' = $PageUrl }
        if (-not $Thumb) {
            $og = [regex]::Match($page, '<meta[^>]+property="og:image"[^>]*>').Value
            $Thumb = [regex]::Match($og, 'content="([^"]+)"').Groups[1].Value
        }
    }
    elseif ($Source -eq 'wallpaperwaifu') {
        if ($PageUrl -notmatch '^https://wallpaperwaifu\.com/') { throw 'Invalid wallpaperwaifu page URL.' }
        $resp = Invoke-WebRequest -Uri $PageUrl -UseBasicParsing -TimeoutSec 45 -Headers @{ 'User-Agent' = $UA } -SessionVariable ws
        $page = $resp.Content
        $tagBlock = [regex]::Match($page, '(?s)<a[^>]*id="wf-download"[^>]*>').Value
        $token = [regex]::Match($tagBlock, 'data-url="([^"]+)"').Groups[1].Value
        if (-not $token) { throw 'This item has no download token on wallpaperwaifu.' }
        $url = "https://go.wallpaperwaifu.com/download.php?video=$token"
        $dlHeaders = @{ 'User-Agent' = $UA; 'Referer' = $PageUrl }
        if (-not $Thumb) {
            $og = [regex]::Match($page, '<meta[^>]+property="og:image"[^>]*>').Value
            $Thumb = [regex]::Match($og, 'content="([^"]+)"').Groups[1].Value
        }
    }
    else {
        throw "Unknown source: $Source"
    }

    $safe = Get-SafeName $Title $fallback
    $dest = Join-Path $MyProjects ($safe + '.mp4')
    $n = 2
    while (Test-Path -LiteralPath $dest) {
        $existing = Get-Item -LiteralPath $dest
        if ($existing.Length -gt 0) {
            $info = Get-VideoInfo $dest
            if ($info.codec -eq 'hevc' -or $info.codec -eq 'h265') {
                if (-not (ConvertTo-H264Video $dest)) {
                    throw 'This video is HEVC (H.265) and could not be converted to H.264. Install ffmpeg with libx264 support, then try again.'
                }
            }
            if (-not (Repair-FragmentedMp4 $dest)) {
                throw 'This video uses a fragmented MP4 container that could not be repaired. Install ffmpeg, then try again.'
            }
            $existing = Get-Item -LiteralPath $dest
            $result = [pscustomobject]@{
                path     = $dest
                folder   = $MyProjects
                name     = (Split-Path -Leaf $dest)
                title    = $safe
                type     = 'video'
                bytes    = $existing.Length
                existing = $true
                source   = $Source
                page     = $PageUrl
                thumb    = $Thumb
            }
            Save-LibraryEntry $result
            return $result
        }
        $dest = Join-Path $MyProjects ("$safe ($n).mp4")
        $n++
    }

    $splat = @{
        Uri             = $url
        OutFile         = $dest
        UseBasicParsing = $true
        Headers         = $dlHeaders
        TimeoutSec      = 600
    }
    if ($ws) { $splat.WebSession = $ws }
    Invoke-WebRequest @splat | Out-Null

    if (-not (Test-Path -LiteralPath $dest)) { throw 'Download failed - no file was written.' }
    $size = (Get-Item -LiteralPath $dest).Length
    if ($size -lt 1024) {
        Remove-Item -LiteralPath $dest -Force -ErrorAction SilentlyContinue
        throw 'Download failed - the server returned an empty file.'
    }

    # Wallpaper Engine plays videos through the Windows media stack. Windows
    # does not include an HEVC decoder by default, so H.265 downloads fail to
    # open (error 80040154). Convert them to universally supported H.264.
    $info = Get-VideoInfo $dest
    if ($info.codec -eq 'hevc' -or $info.codec -eq 'h265') {
        if (-not (ConvertTo-H264Video $dest)) {
            Remove-Item -LiteralPath $dest -Force -ErrorAction SilentlyContinue
            throw 'This video is HEVC (H.265) and could not be converted to H.264. Install ffmpeg with libx264 support, then try again.'
        }
    }
    if (-not (Repair-FragmentedMp4 $dest)) {
        Remove-Item -LiteralPath $dest -Force -ErrorAction SilentlyContinue
        throw 'This video uses a fragmented MP4 container that could not be repaired. Install ffmpeg, then try again.'
    }
    $size = (Get-Item -LiteralPath $dest).Length

    $result = [pscustomobject]@{
        path     = $dest
        folder   = $MyProjects
        name     = (Split-Path -Leaf $dest)
        title    = $safe
        type     = 'video'
        bytes    = $size
        existing = $false
        source   = $Source
        page     = $PageUrl
        thumb    = $Thumb
    }
    Save-LibraryEntry $result
    $result
}

# ---------------------------------------------------------------- app state

function Get-Status {
    $videos = @(Get-ChildItem -LiteralPath $MyProjects -File -Filter '*.mp4' -ErrorAction SilentlyContinue)
    $scenes = @(Get-ChildItem -LiteralPath $MyProjects -Directory -ErrorAction SilentlyContinue |
        Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'project.json') })
    [pscustomobject]@{
        myprojects    = $MyProjects
        videos        = $videos.Count
        scenes        = $scenes.Count
        engineRunning = [bool](Get-EngineProcess)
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

function Get-EngineProcess {
    Get-Process wallpaper64, wallpaper32 -ErrorAction SilentlyContinue | Select-Object -First 1
}

function Ensure-Engine {
    if (Get-EngineProcess) { return $true }

    $launcher = Join-Path $WeRoot 'launcher.exe'
    if (Test-Path -LiteralPath $launcher) {
        Start-Process -FilePath $launcher -WorkingDirectory $WeRoot
    }
    elseif (Test-Path -LiteralPath $WeExe) {
        Start-Process -FilePath $WeExe -WorkingDirectory $WeRoot
    }
    else {
        return $false
    }

    for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Milliseconds 500
        if (Get-EngineProcess) { return $true }
    }
    return $false
}

function Use-Wallpaper {
    param([string]$Path)

    if ([string]::IsNullOrWhiteSpace($Path)) { throw 'Missing wallpaper path.' }
    $full = [IO.Path]::GetFullPath($Path)
    $root = [IO.Path]::GetFullPath($MyProjects).TrimEnd('\') + '\'
    if (-not $full.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Wallpaper path is outside projects\myprojects.'
    }
    if (-not (Test-Path -LiteralPath $full)) { throw 'Wallpaper path does not exist.' }
    $fileName = [IO.Path]::GetFileName($full)
    $ext = [IO.Path]::GetExtension($full).ToLowerInvariant()
    if ($ext -ne '.mp4' -and $fileName -ne 'project.json') {
        throw 'Use an MP4 or a scene project.json.'
    }
    if (-not (Ensure-Engine)) { throw 'Wallpaper Engine is not running and could not be started.' }

    $engine = Get-EngineProcess
    $engineExe = $WeExe
    if ($engine -and $engine.Path) {
        $engineExe = $engine.Path
    }
    elseif (-not (Test-Path -LiteralPath $engineExe)) {
        $engineExe = Join-Path $WeRoot 'wallpaper32.exe'
    }
    if (-not (Test-Path -LiteralPath $engineExe)) { throw "Wallpaper Engine executable not found: $engineExe" }

    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = $engineExe
    $psi.Arguments = '-control openWallpaper -file "' + $full + '"'
    $psi.WorkingDirectory = $WeRoot
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true

    $process = [Diagnostics.Process]::Start($psi)
    $stdout = $process.StandardOutput.ReadToEnd()
    $stderr = $process.StandardError.ReadToEnd()
    $process.WaitForExit(30000) | Out-Null
    if ($process.ExitCode -ne 0) {
        $detail = (($stderr + ' ' + $stdout) -replace '\s+', ' ').Trim()
        if (-not $detail) { $detail = "exit code $($process.ExitCode)" }
        throw "Wallpaper Engine could not apply it: $detail"
    }

    [pscustomobject]@{
        ok            = $true
        applied       = $true
        path          = $full
        engineRunning = $true
    }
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
                $page = 1
                $pageRaw = [string]$req.QueryString['page']
                if (-not [string]::IsNullOrWhiteSpace($pageRaw)) {
                    $parsed = 0
                    if ([int]::TryParse($pageRaw, [ref]$parsed) -and $parsed -gt 0) { $page = $parsed }
                }
                $fresh = ([string]$req.QueryString['refresh'] -eq '1')
                $srcRaw  = [string]$req.QueryString['sources']
                $srcList = @()
                if (-not [string]::IsNullOrWhiteSpace($srcRaw)) {
                    $srcList = @($srcRaw.Split(',') | ForEach-Object { $_.Trim().ToLowerInvariant() } | Where-Object { $_ })
                }
                Send-Json $ctx (Get-DiscoverFeed $topic $page -Sources $srcList -Fresh:$fresh)
            }
            elseif ($req.HttpMethod -eq 'GET' -and $path -eq '/api/thumb') {
                $imageUrl = [Uri]::UnescapeDataString([string]$req.QueryString['u'])
                Send-Thumb $ctx $imageUrl
            }
            elseif ($req.HttpMethod -eq 'GET' -and $path -eq '/api/cover') {
                $coverSrc = [string]$req.QueryString['path']
                $coverFile = $null
                if (-not [string]::IsNullOrWhiteSpace($coverSrc)) {
                    try {
                        $coverFull = [IO.Path]::GetFullPath($coverSrc)
                        $rootFull  = [IO.Path]::GetFullPath($MyProjects).TrimEnd('\') + '\'
                        if (-not $coverFull.StartsWith($rootFull, [StringComparison]::OrdinalIgnoreCase)) {
                            Send-Bytes $ctx ([byte[]]@()) 'text/plain' 400
                        }
                        elseif (Test-VideoPlayable $coverFull) { $coverFile = Get-CoverFile $coverFull }
                    }
                    catch { }
                }
                if ($coverFile) { Send-File $ctx $coverFile 'image/jpeg' }
                elseif ($coverSrc) { Send-Bytes $ctx ([byte[]]@()) 'text/plain' 404 }
                else { Send-Bytes $ctx ([byte[]]@()) 'text/plain' 400 }
            }
            elseif ($req.HttpMethod -eq 'GET' -and $path -eq '/api/localpreview') {
                $previewSrc = [string]$req.QueryString['path']
                $previewFile = $null
                if (-not [string]::IsNullOrWhiteSpace($previewSrc)) {
                    $previewFile = Get-LocalPreviewFile $previewSrc
                }
                if ($previewFile) {
                    $ext = [IO.Path]::GetExtension($previewFile).ToLowerInvariant()
                    $type = if ($ext -eq '.png') { 'image/png' } elseif ($ext -eq '.gif') { 'image/gif' } else { 'image/jpeg' }
                    Send-File $ctx $previewFile $type
                }
                elseif ($previewSrc) { Send-Bytes $ctx ([byte[]]@()) 'text/plain' 404 }
                else { Send-Bytes $ctx ([byte[]]@()) 'text/plain' 400 }
            }
            elseif ($req.HttpMethod -eq 'GET' -and $path -eq '/api/preview') {
                $source = [string]$req.QueryString['source']
                $page = [Uri]::UnescapeDataString([string]$req.QueryString['page'])
                Send-Json $ctx (Get-Preview -Source $source -PageUrl $page)
            }
            elseif ($req.HttpMethod -eq 'GET' -and $path -eq '/api/library') {
                Send-Json $ctx (Get-Library)
            }
            elseif ($req.HttpMethod -eq 'GET' -and $path -eq '/api/status') {
                Send-Json $ctx (Get-Status)
            }
            elseif ($req.HttpMethod -eq 'POST' -and $path -eq '/api/search') {
                $body   = Read-Json $ctx
                $query  = [string]$body.q
                $source = [string]$body.source
                if ([string]::IsNullOrWhiteSpace($query)) { throw 'Type something to search for.' }

                $page = 1
                if ($body.page) {
                    $parsed = 0
                    if ([int]::TryParse([string]$body.page, [ref]$parsed) -and $parsed -gt 0) { $page = $parsed }
                }
                if ($page -gt 100) { $page = 100 }

                $srcRaw  = $body.sources
                $srcList = @()
                if ($srcRaw) {
                    if ($srcRaw -is [string]) { $srcList = @($srcRaw.Split(',')) }
                    else { $srcList = @($srcRaw | ForEach-Object { [string]$_ }) }
                    $srcList = @($srcList | ForEach-Object { $_.Trim().ToLowerInvariant() } | Where-Object { $_ })
                }

                if ($srcList.Count -gt 0) {
                    $searchData = Get-SearchFeed $query $page -Sources $srcList
                }
                else {
                $motion = @()
                $hut    = @()
                $errors = @()
                if ($source -eq 'all' -or $source -eq 'motionbgs') {
                    if ($page -eq 1) {
                        try { $motion = @(Search-MotionBgs $query) }
                        catch { $errors += "motionbgs: $($_.Exception.Message)" }
                    }
                }
                if ($source -eq 'all' -or $source -eq 'desktophut') {
                    try {
                        if ($page -eq 1) { $hut = @(Get-DesktophutSearchPage $query 1) }
                        else { $hut = @(Get-DesktophutSearchPage $query $page) }
                    }
                    catch { $errors += "desktophut: $($_.Exception.Message)" }
                }

                $results = @(Merge-Feeds $motion $hut 40)
                if ($results.Count -eq 0 -and $errors.Count -gt 0) { throw ($errors -join ' | ') }
                $hasMore = ($hut.Count -ge 12)

                $searchData = [pscustomobject]@{
                    results = @($results)
                    errors  = @($errors)
                    page    = $page
                    hasMore = $hasMore
                }
                }

                Send-Json $ctx $searchData
            }
            elseif ($req.HttpMethod -eq 'POST' -and $path -eq '/api/download') {
                $body = Read-Json $ctx
                $saved = Save-Wallpaper -Source $body.source -PageUrl $body.page -Title $body.title -Quality $body.quality -Thumb $body.thumb
                Send-Json $ctx ([pscustomobject]@{
                    ok       = $true
                    path     = $saved.path
                    folder   = $saved.folder
                    name     = $saved.name
                    title    = $saved.title
                    type     = $saved.type
                    mb       = [math]::Round($saved.bytes / 1MB, 1)
                    existing = $saved.existing
                    entry    = [pscustomobject]@{
                        page   = $saved.page
                        source = $saved.source
                        title  = $saved.title
                        path   = $saved.path
                        folder = $saved.folder
                        type   = $saved.type
                        thumb  = [string]$body.thumb
                    }
                })
            }
            elseif ($req.HttpMethod -eq 'POST' -and $path -eq '/api/use') {
                $body = Read-Json $ctx
                Send-Json $ctx (Use-Wallpaper -Path ([string]$body.path))
            }
            elseif ($req.HttpMethod -eq 'POST' -and $path -eq '/api/reveal') {
                $body = Read-Json $ctx
                Show-InExplorer -Path ([string]$body.path)
                Send-Json $ctx ([pscustomobject]@{ ok = $true })
            }
            elseif ($req.HttpMethod -eq 'POST' -and $path -eq '/api/open') {
                $body = Read-Json $ctx
                $openUrl = [string]$body.url
                if ($openUrl -notmatch '^https?://(?:www\.)?(?:motionbgs\.com|desktophut\.com|moewalls\.com|wallpaperwaifu\.com)(?:/|$)') {
                    Send-Json $ctx ([pscustomobject]@{ ok = $false; error = 'URL not allowed.' }) 400
                }
                else {
                    Start-Process $openUrl
                    Send-Json $ctx ([pscustomobject]@{ ok = $true })
                }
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
