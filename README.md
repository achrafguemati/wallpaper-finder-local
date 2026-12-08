# Wallpaper Finder

Local wallpaper browser for Wallpaper Engine. Opens on a **Discover** feed, searches **free**
animated-wallpaper sites and downloads MP4s straight into `projects\myprojects`, where
Wallpaper Engine picks them up. No Steam, no account, no Workshop.

## Start

Double-click **`start.cmd`** (or run `serve.ps1` with PowerShell). A browser opens at
`http://localhost:17890` (or the next free port if that one is taken).

Leave the PowerShell window open while you use it. Close it to stop the tool.

## Use

1. **Discover** loads by itself: *Trending* is motionbgs's home + desktophut's popular page.
   Topic pills (*Anime, Games, Nature, Cars, Space, Movies, Cyberpunk*) load themed feeds;
   **refresh** re-pulls the current topic.
2. Or type a query — `naruto`, `cyberpunk`, `genshin`, `rainy city`, `jdm car`…
3. Pick a source (`all`, `motionbgs`, `desktophut`) and quality (4K / HD).
4. Hit **Download** on a card. The file is written to `projects\myprojects`.
5. Press **Reload Wallpaper Engine** in the bar at the bottom, then open Wallpaper Engine →
   **Installed**. The new wallpaper is there; set it like any other.

Discover feeds are cached for 10 minutes; `refresh` bypasses the cache.

## Wallpaper Engine Discover

The same free feed can appear inside Wallpaper Engine's own **Discover** tab, using WE's native
tabs, search box, sort control and wallpaper cards. No Steam account is needed.

1. Leave `serve.ps1` running.
2. Run **`we-inject\install.cmd`**.
3. Restart Wallpaper Engine, then click **Discover**.
4. Type in the native search box; click a card to download it. After the first download, a
   **Reload** button appears next to the search box.

To remove it, run **`we-inject\uninstall.cmd`** and restart Wallpaper Engine. The installer backs
up `ui\dist\index.html` and only adds `scripts\wallpaper-finder-we.js`; Wallpaper Engine updates
overwrite `ui\dist`, so re-run the installer after an update. The native Discover layout is
intended for windows **1280px wide or larger**; narrower windows can clip the source tabs or sort
control.

The installer does not touch `sc.flag`, Wallpaper Engine settings, playlists, or the separate
crash-fix project.

## Sources

| Source | What it is | Notes |
|---|---|---|
| motionbgs.com | 4K animated wallpapers, anime/game focused | direct `.mp4` (3840×2160 and 1920×1080) |
| desktophut.com | 4K animated wallpapers, large catalogue | direct `.mp4` |

Both are free, public sites. The tool only downloads files the site serves publicly; it does not
bypass logins, paywalls or ads on the source pages. If a site changes its markup, the matching
parser in `serve.ps1` may need a small update.

## Files

```
wallpaper-finder\
  start.cmd          double-click launcher
  serve.ps1          local server + search + download logic
  public\
    index.html       UI shell
    style.css        styling
    app.js           UI behaviour
  we-inject\
    install.cmd      install the native Discover feed
    uninstall.cmd    restore the original Wallpaper Engine UI
    wallpaper-finder-we.js  injected native Discover integration
```

## API (for tinkering)

| Route | Body | Result |
|---|---|---|
| `GET /api/status` | — | library path, video count, engine running |
| `GET /api/thumb?u=<url>` | — | cached thumbnail for an allowed source |
| `GET /api/discover?topic=<topic>` | — | `{topic, results, errors}` (add `&refresh=1` to bypass the cache) |
| `POST /api/search` | `{q, source}` | `{results, errors}` |
| `POST /api/download` | `{source, page, title, quality}` | `{ok, path, name, mb, existing}` |
| `POST /api/reveal` | `{path}` | opens Explorer |
| `POST /api/reload` | — | restarts Wallpaper Engine via `launcher.exe` so it re-scans `myprojects` |
| `POST /api/quit` | — | stops the server |

## Notes

- Downloads keep their original title as the filename, so they are searchable in WE.
- Duplicate titles are detected: if the file is already in `myprojects`, it is not downloaded again.
- Thumbnails are proxied and cached in `.cache\thumbs` (safe to delete; it refills itself).
- The server listens on `localhost` only and only fetches images from the two supported sites.
- `.mp4` only — scene (`.pkg`) wallpapers require the Steam Workshop, so they are out of scope.
- The crash fix (`wallpaper-engine-wake-crash-fix`) is unrelated and untouched by this tool.
