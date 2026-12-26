# Wallpaper Finder

Local wallpaper browser for Wallpaper Engine. Opens on a **Discover** feed, searches four **free**
animated-wallpaper sites, previews each wallpaper, installs it into `projects\myprojects`, and can
apply it with one click. No Steam account, no Workshop subscription.

## Requirements

- **Wallpaper Engine** installed and licensed through Steam. This project does **not** include,
  bundle, or redistribute Wallpaper Engine or its installer. Each user must install Wallpaper
  Engine from Steam themselves.
- Windows 10 or Windows 11 with PowerShell 5.1+.
- Optional: **ffmpeg** on `PATH`. It is used for video cover thumbnails, for automatically
  converting HEVC (H.265) downloads to H.264 so they play on Windows without the HEVC extension,
  and for losslessly remuxing fragmented MP4 (DASH) downloads so Wallpaper Engine can play them.

## Start

After you patch Wallpaper Engine, the helper is managed automatically. A tiny hidden watcher
starts at login (and immediately after patching) and starts the helper in the background whenever
Wallpaper Engine is open and not minimized. When Wallpaper Engine is minimized or closed, the
helper is stopped as well.

You can still double-click **`start.cmd`** to run the helper with a visible console window, or
**`start-hidden.cmd`** to run one in the background yourself. The browser UI opens at
`http://localhost:17890` (or the next free port if that one is taken).

Close the console window (or stop the hidden PowerShell process) to stop a manually started
helper. The native Wallpaper Engine Discover page still browses and searches without the helper,
but the helper is required for detail previews from MoeWalls/WallpaperWaifu and for
**Install** / **Use wallpaper**.

## Download and patch

1. On GitHub, open the **Releases** page and download the latest `wallpaper-finder-local-*.zip`
   (or use **Code → Download ZIP** for the latest source).
2. Extract the ZIP anywhere, for example `C:\Tools\wallpaper-finder-local`.
3. Double-click **`patch-wallpaper-engine.bat`**. If Wallpaper Engine is not found automatically,
   paste its folder when asked.
4. Restart Wallpaper Engine and open **Discover**.
5. That's it — while Wallpaper Engine is open and not minimized, the helper starts automatically.
   Run **`start.cmd`** only if you want the standalone browser UI or manual control.

The patch backs up `ui\dist\index.html` before changing it. To undo, run
**`unpatch-wallpaper-engine.bat`** and restart Wallpaper Engine.

## Updates

- Download the newest release (or `git pull`) and replace the tool files.
- Run **`patch-wallpaper-engine.bat`** again after replacing the files.
- A Wallpaper Engine update also overwrites `ui\dist`, so re-run the patch after any Wallpaper
  Engine update.
- There is no automatic updater; check the GitHub Releases page for new versions.

## Use

1. **Discover** loads by itself from four free sources: MotionBGS, DesktopHut, MoeWalls and
   WallpaperWaifu. Topic pills (*Trending, Anime, Games, Nature, Cars, Space, Cyberpunk, Movies*)
   load themed feeds; **refresh** re-pulls the current topic.
2. Or type a query — `naruto`, `cyberpunk`, `genshin`, `rainy city`, `jdm car`…
3. Pick a source (`all`, `motionbgs`, `desktophut`, `moewalls`, `wallpaperwaifu`) and quality.
4. Hit **Download** on a card. Videos are written to `projects\myprojects`; DesktopHut
   packages (scene projects or HTML5 web wallpapers) are extracted into a folder there.
5. Press **Use wallpaper** to apply it immediately. The button uses Wallpaper Engine's own command
   line, so no restart is needed. To browse it in the UI later, press **Reload Wallpaper Engine**
   and open **Installed**.

Discover feeds are cached for 10 minutes; `refresh` bypasses the cache.

## Wallpaper Engine Discover

The free feed appears inside Wallpaper Engine's own **Discover** tab with the native design
unchanged — same tabs, search box, Filter results button, sort control, cards, detail panel,
footer page numbers, and Playlist row, all in exactly the same places as the native **Installed**
page. Only the data source changes: instead of the Steam Workshop feed (which needs Steam),
Discover loads four free wallpaper sites. No Steam account is needed, and this unlocks Discover
on editions where the Workshop feed does not work.

Browsing tries the local helper first and falls back to direct site fetches when it is unavailable.
The footer shows **`N loaded · 4 free sources`** for four-source feeds and **`N found`** for
searches; if the helper is offline and the legacy two-source fallback is active, it shows
**`N / 35,875+`**. Click a card to see its poster or WebM preview and real details
(source, type, quality, size, tags) in the native right-hand panel. There is no Properties block.
The panel's **Open** link opens the source page, **Copy** copies it, **More** searches for a
related tag, and **Folder** appears after install. The panel's `×` clears the selection.

WebM previews are tried per card. After three failures in one session the player stays off and
posters are used, so one bad video never breaks the rest of the feed.

1. Run **`patch-wallpaper-engine.bat`** from the repository folder.
2. Restart Wallpaper Engine, then click **Discover**.
3. Type in the native search box to search all four free sources.

**Install** downloads the wallpaper into `projects\myprojects` (a video file, or an extracted
scene project for DesktopHut scenes) and the button flips to **Reinstall**; **Use wallpaper**
applies it to your desktop. Both buttons check the helper first: if it is starting, the panel
briefly waits and shows **Starting the wallpaper helper...**; if it is still offline, it offers
**Retry** and the automatic watcher restarts the helper as soon as Wallpaper Engine is visible
and not minimized. The helper must be running for installs, applies and new-source previews;
browsing, searching and paging work without it.

The native **Mobile / Displays / Settings** row and the three source tabs stay visible, and
switching back to **Installed** or **Workshop** restores the original native layout exactly.

To remove it, run **`unpatch-wallpaper-engine.bat`** (or `we-inject\uninstall.cmd`) and restart
Wallpaper Engine. This also removes the login watcher and stops the automatic helper. The installer backs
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
| desktophut.com | 4K animated wallpapers, large catalogue | scene `.zip` (`project.json` + `scene.pkg`), HTML5 web `.zip` (`index.html` + assets), or direct `.mp4` |
| moewalls.com | anime/game live wallpapers | WebM preview; 1080p H.264 `.mp4` download |
| wallpaperwaifu.com | anime/game live wallpapers | WebM preview; 1080p H.264 `.mp4` download |

All four are free, public sites. The tool only downloads files the site serves publicly; it does
not bypass logins, paywalls or ads on the source pages. If a site changes its markup, the matching
parser in `serve.ps1` may need a small update.

## Files

```
wallpaper-finder\
  start.cmd          manual launcher (visible console)
  start-hidden.cmd   manual launcher in the background
  watch-helper.ps1   hidden watcher: starts/stops the helper with Wallpaper Engine
  serve.ps1          local server + preview + search + install/use logic
  public\
    index.html       UI shell
    style.css        styling
    app.js           UI behaviour
  we-inject\
    install.cmd      install the native Discover feed
    uninstall.cmd    restore the original Wallpaper Engine UI
    wallpaper-finder-we.js  injected native Discover integration
  tests\
    api-smoke.ps1    end-to-end API check (add -Pagination / -DownloadScene / -DownloadVideo for the deep checks)
  .cache\
    library.json     installed-page manifest (safe to delete)
```

## API (for tinkering)

| Route | Body | Result |
|---|---|---|
| `GET /api/status` | — | library path, video/scene counts, engine running |
| `GET /api/thumb?u=<url>` | — | cached thumbnail for an allowed source |
| `GET /api/discover?topic=<topic>&page=<n>` | — | `{topic, page, hasMore, results, errors}` (add `&sources=all` for four sources, `&refresh=1` to bypass the cache) |
| `POST /api/search` | `{q, source, page}` or `{q, sources:'all', page}` | `{results, errors, page, hasMore, sources}` |
| `GET /api/preview?source=<s>&page=<url>` | — | `{kind, preview, poster, qualities}` |
| `GET /api/library` | — | `{entries, files}` installed-page manifest; each entry carries a `thumb` URL when known |
| `POST /api/download` | `{source, page, title, thumb, quality}` | `{ok, path, folder, name, type, mb, existing, entry}` (`thumb` is stored on the library entry) |
| `POST /api/use` | `{path}` | applies the video or scene project through `wallpaper64.exe` |
| `POST /api/reveal` | `{path}` | opens Explorer |
| `POST /api/open` | `{url}` | opens a supported source page in the default browser |
| `POST /api/reload` | — | restarts Wallpaper Engine via `launcher.exe` so it re-scans `myprojects` |
| `POST /api/quit` | — | stops the server |

## Notes

- Downloads keep their original title as the filename/folder, so they are searchable in WE.
- Duplicate titles are detected: if the file or scene folder is already in `myprojects`, it is
  reused instead of downloaded again.
- DesktopHut packages are extracted and repaired: scene projects keep their `project.json` +
  `scene.pkg`; HTML5 web packages (identified by `index.html`, even when DesktopHut labels them
  Scene) get a generated `project.json` with `type: web`. The title is set to the feed title and
  a `preview.jpg` is created from the package artwork so Wallpaper Engine shows them correctly.
- Thumbnails are proxied and cached in `.cache\thumbs` (safe to delete; it refills itself).
- Installed state is remembered in `.cache\library.json`; missing records are rebuilt from
  `myprojects` on startup, so deleting the cache only loses icons/source links. The injected
  Installed tab re-registers the library after each Wallpaper Engine restart.
- Incomplete videos (an MP4/MOV without a `moov` atom) are hidden from Installed instead of
  showing a blank card and broken preview. The files stay in `myprojects` untouched.
- The server listens on `localhost` only and only fetches from the four supported sites.
- Scene packages and videos are both supported now. The crash fix
  (`wallpaper-engine-wake-crash-fix`) is unrelated and untouched by this tool.

## License

MIT - see [LICENSE](LICENSE). Wallpaper Engine is a separate commercial product by Skutta
Software GmbH; it is not covered by this license and must not be redistributed with this
project.
