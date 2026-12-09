# Wallpaper Finder

Local wallpaper browser for Wallpaper Engine. Opens on a **Discover** feed, searches **free**
animated-wallpaper sites, previews each wallpaper, installs it into `projects\myprojects`, and can
apply it with one click. No Steam, no account, no Workshop.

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
4. Hit **Download** on a card. Videos are written to `projects\myprojects`; DesktopHut scene
   packages are extracted into a folder there.
5. Press **Use wallpaper** in the saved bar to apply it immediately. The button uses Wallpaper
   Engine's own command line, so no restart is needed. To browse it in the UI later, press
   **Reload Wallpaper Engine** and open **Installed**.

Discover feeds are cached for 10 minutes; `refresh` bypasses the cache.

## Wallpaper Engine Discover

The same free feed can appear inside Wallpaper Engine's own **Discover** tab, using WE's native
tabs, search box, sort control and wallpaper cards. No Steam account is needed.

The free feed uses the same layout as the native **Installed** page: a card grid on the left with
numbered pagination underneath, a persistent preview panel on the right (poster, title, source,
type, quality pills, **Install**, **Use**, and a link to the source page), and a shelf along the
bottom with the wallpapers you have installed from free sources — click a shelf tile to preview
it, or **Use** to apply it straight from the shelf. The first card is selected automatically when
the feed loads or changes page; the panel's `×` clears the selection. Page 2+ of Trending and of
each topic feed the next batch of cards without repeating earlier pages; search results paginate
the same way (page 2+ comes from DesktopHut, since MotionBGS search has no pagination).

1. Leave `serve.ps1` running.
2. Run **`we-inject\install.cmd`**.
3. Restart Wallpaper Engine, then click **Discover**.
4. Type in the native search box. Click a card to preview it in the panel: choose a quality,
   **Install** it into `projects\myprojects`, then **Use wallpaper** to apply it. Installed cards
   keep the native save icon and a quick **USE** button.

The native **Mobile / Displays / Settings** row and the three source tabs stay visible in the
free feed, and switching back to **Installed** or **Workshop** restores the original native
layout. The **Reload** button next to the search box rescans `myprojects` in the native Installed
tab; applying a wallpaper with **Use** does not need it.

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
| desktophut.com | 4K animated wallpapers, large catalogue | scene `.zip` (`project.json` + `scene.pkg`) or direct `.mp4` |

Both are free, public sites. The tool only downloads files the site serves publicly; it does not
bypass logins, paywalls or ads on the source pages. If a site changes its markup, the matching
parser in `serve.ps1` may need a small update.

## Files

```
wallpaper-finder\
  start.cmd          double-click launcher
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
    api-smoke.ps1    end-to-end API check (add -Pagination / -DownloadScene for the deep checks)
  .cache\
    library.json     installed-page manifest (safe to delete)
```

## API (for tinkering)

| Route | Body | Result |
|---|---|---|
| `GET /api/status` | — | library path, video/scene counts, engine running |
| `GET /api/thumb?u=<url>` | — | cached thumbnail for an allowed source |
| `GET /api/discover?topic=<topic>&page=<n>` | — | `{topic, page, hasMore, results, errors}` (add `&refresh=1` to bypass the cache) |
| `POST /api/search` | `{q, source, page}` | `{results, errors, page, hasMore}` |
| `GET /api/preview?source=<s>&page=<url>` | — | `{kind, preview, poster, qualities}` |
| `GET /api/library` | — | `{entries, files}` installed-page manifest; each entry carries a `thumb` URL when known |
| `POST /api/download` | `{source, page, title, thumb, quality}` | `{ok, path, folder, name, type, mb, existing, entry}` (`thumb` is stored on the library entry) |
| `POST /api/use` | `{path}` | applies the video or scene project through `wallpaper64.exe` |
| `POST /api/reveal` | `{path}` | opens Explorer |
| `POST /api/reload` | — | restarts Wallpaper Engine via `launcher.exe` so it re-scans `myprojects` |
| `POST /api/quit` | — | stops the server |

## Notes

- Downloads keep their original title as the filename/folder, so they are searchable in WE.
- Duplicate titles are detected: if the file or scene folder is already in `myprojects`, it is
  reused instead of downloaded again.
- DesktopHut scene packages are extracted, their `project.json` title is set to the feed title,
  and a `preview.jpg` is created from the package artwork so Wallpaper Engine shows them correctly.
- Thumbnails are proxied and cached in `.cache\thumbs` (safe to delete; it refills itself).
- Installed state is remembered in `.cache\library.json`; deleting it only clears the saved icons.
- The server listens on `localhost` only and only fetches images from the two supported sites.
- Scene packages and videos are both supported now. The crash fix
  (`wallpaper-engine-wake-crash-fix`) is unrelated and untouched by this tool.
