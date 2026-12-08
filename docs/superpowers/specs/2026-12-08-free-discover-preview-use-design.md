# Free Discover: Preview, Install, Use — Design

## Intent

Make free wallpapers inside Wallpaper Engine's native Discover behave like a complete marketplace:
click a tile, watch a preview, choose quality, install into `projects\myprojects`, then apply it
with one click. The flow must work for both motionbgs videos and DesktopHut scene packages, and
must remember what is already installed after a UI restart.

## Goals

- Tile click opens a native-styled preview drawer, not a download.
- Animated preview for motionbgs and DesktopHut, with thumbnail fallback.
- Quality choice for motionbgs (4K / HD); DesktopHut scene has one install option.
- Install downloads into `projects\myprojects`; DesktopHut ZIPs are extracted as valid scene projects.
- Use applies the installed wallpaper through Wallpaper Engine's CLI and reports success.
- Installed state is hydrated from the server, so saved cards survive reloads and searches.
- Errors, duplicate clicks, keyboard use, and focus are handled.
- The standalone localhost UI keeps working and gains the same scene support and Use action.

## Non-Goals

- No Steam account, Workshop, login, or paid content.
- No new web page or iframe inside Discover; the native browse page remains the shell.
- No editing of Wallpaper Engine's `ui\dist\scripts\scripts.js`.
- No changes to `sc.flag`, WE settings/playlists, or the published crash-fix project.
- No background download queue; one install at a time per drawer is enough.

## Constraints

- Injection stays reversible through `we-inject\install.ps1` / `uninstall.ps1`.
- Downloads go under `projects\myprojects` only.
- Native tabs, search, sort, and winter styling stay visible and functional.
- Server remains local-only on `localhost:17890`; source URLs are validated.
- The clean native layout target is 1280px wide or larger.

## Approach

Use the existing injected native grid and add one native-styled overlay drawer. The local server
owns source-page inspection, preview URLs, ZIP extraction, library state, and CLI application. The
injected script owns presentation and the click flow. This keeps source-specific logic out of the
browser and makes the standalone UI reuse the same API.

Rejected alternatives:

- Driving Angular's native detail view: it is Steam-bound and would fight `currentSelection`.
- Downloading on tile click: current behavior, no preview, no quality choice, no Use step.
- A separate preview web page/iframe: rejected by the user; it would not feel native.

## API Design

### `GET /api/preview?source=<source>&page=<url>`

Returns:

```json
{
  "ok": true,
  "kind": "video",
  "preview": "https://motionbgs.com/media/10478/slug.960x540.mp4",
  "poster": "https://...",
  "qualities": [
    { "value": "2160p", "label": "4K" },
    { "value": "1080p", "label": "HD" }
  ]
}
```

- motionbgs: resolve the media id/slug from the page; preview is the `.960x540.mp4` variant.
- DesktopHut: resolve `.../previews/<slug>-player.mp4`; kind is `scene` when the page offers a ZIP
  with `project.json` + `scene.pkg`, otherwise `video` when it offers a direct MP4.
- If page inspection fails, return `ok: true` with `preview: ""` and a best-effort kind/qualities;
  the drawer shows the thumbnail and the install error is reported on install.

### `POST /api/download`

Request unchanged: `{ source, page, title, quality }`.

Response gains:

```json
{
  "ok": true,
  "path": "...\\projects\\myprojects\\Title\\project.json",
  "folder": "...\\projects\\myprojects\\Title",
  "name": "Title",
  "title": "Title",
  "type": "scene",
  "mb": 20.5,
  "existing": false,
  "entry": { "key": "...", "source": "desktophut", "page": "...", "title": "...", "path": "...", "type": "scene" }
}
```

- motionbgs writes `<safe title>.mp4`, type `video`.
- DesktopHut downloads the ZIP, validates entries, extracts to a temp folder, then copies a valid
  scene project to `<safe title>\`: `project.json`, `scene.pkg`, `preview.jpg` (copied from
  `original-preview.jpg` or `thumbnail.jpg`), plus the other assets.
- `project.json` keeps `file: "scene.json"` (that file lives inside `scene.pkg`), gets the feed
  title, and gets `preview: "preview.jpg"` with that file present.
- If the ZIP contains a direct MP4 instead of a project, save it as a video.
- A manifest at `.cache\library.json` records installed entries by page URL.

### `GET /api/library`

Returns `{ ok, entries, files }`. `entries` are manifest records keyed by `page`; `files` are
existing `myprojects` files/folders for title fallback. The injected UI hydrates saved cards from
this endpoint.

### `POST /api/use`

Request `{ path }`. Validates the path is inside `myprojects`, ensures the engine is running (start
`launcher.exe` if needed, wait up to 10s), then runs:

```text
wallpaper64.exe -control openWallpaper -file <project.json or .mp4>
```

Returns `{ ok: true, applied: true, path, engineRunning: true }`.

## Native Menu Compatibility

The screenshots show the source tabs becoming uneven after switching, and the native
Mobile / Displays / Settings row disappearing in free mode. Both are compatibility bugs:

- `fitFreeLayout()` writes inline `width`/`flex` styles onto native tabs and containers. Those
  styles stay after `exitFreeMode()` and override the native CSS, so Installed becomes a narrow
  tab and Discover/Workshop stretch. Remove those inline writes; use only free-mode CSS with
  `!important`, and clear any old inline styles on init/exit.
- Do not hide `.browseWallpaperSourceContainer .controls` in free mode. Keep the native
  Mobile / Displays / Settings row, exactly like the Installed page. Equal source tabs come from
  flexing `.sourceBox` and its three children, not from hiding native menus.
- The free grid, search row, sort, and detail panel must return to the original native layout
  immediately after clicking Installed or Workshop. No reload should be required.
- Verify at 1280×800 and 1584×840, including switching Installed → Discover → Workshop →
  Installed and opening the display picker.

## Native UI Design

- Card click / Enter / Space opens `#wf-preview-overlay`.
- Drawer layout: 16:9 media area (looping muted video, poster/thumbnail fallback), source badge,
  title, type, quality select, status line, Install button, Use button, source link, close button.
- Native winter palette: `#101c26` background, `#6ea0b9` border/accent, `#4f88a5` primary,
  `#010203` fields.
- Install is disabled while busy. On success: card gets the native save icon, drawer shows
  "Installed" and enables Use. Use shows "Applied" and leaves the drawer open.
- Escape closes the drawer before the search/exit behavior. Backdrop click closes. Focus moves to
  the close button and returns to the card on close. `role="dialog"`, `aria-modal="true"`.
- Saved state: `state.installed` keyed by page; fallback by normalized title for files not in the
  manifest. Hydrate on entering Discover and after each install.
- Reload button remains for users who want the native Installed tab to rescan; Use does not need it.

## Standalone UI

- Download response handling understands `type`/`folder`/`entry`.
- The saved bar gains a **Use wallpaper** action for the last installed path.
- Scene downloads are shown as scenes, not failed MP4s.
- The existing preview-first flow is optional here; native Discover is the primary experience.

## Decisions

- Preview videos are loaded directly from the source hosts; no media proxy unless testing shows
  playback is blocked. Thumbnails stay proxied through `/api/thumb`.
- DesktopHut scene quality has one option, labelled "Scene 4K".
- Library manifest is JSON in `.cache\library.json`; safe to delete, cards then fall back to title
  matching.
- Use applies immediately and does not restart the UI.
