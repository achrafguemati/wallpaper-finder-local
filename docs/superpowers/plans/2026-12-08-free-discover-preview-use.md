# Free Discover: Preview, Install, Use — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans or superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Native Discover tiles open a preview drawer, install video or DesktopHut scene wallpapers into `projects\myprojects`, and apply them with one Use click, while switching between native tabs restores the original menus exactly.

**Architecture:** Keep the existing injected native grid. The local PowerShell server resolves previews, downloads/extracts scene ZIPs, records a library manifest, and applies wallpapers through `wallpaper64.exe -control openWallpaper`. The injected script owns the native-styled drawer and saved-card state. Remove all inline native-layout mutations that break tab switching.

**Tech Stack:** PowerShell 5.1 HttpListener, vanilla JS, Wallpaper Engine native CSS/CLI.

**Spec:** `docs/superpowers/specs/2026-12-08-free-discover-preview-use-design.md`

## Global Constraints

- Free sources only: motionbgs.com and desktophut.com.
- Downloads only under `projects\myprojects`.
- No Steam/Workshop/account; no iframe or separate web page inside Discover.
- Do not modify `ui\dist\scripts\scripts.js`; injection must stay reversible.
- Do not touch `sc.flag`, WE settings/playlists, or the published crash-fix repo.
- Native Mobile / Displays / Settings menu and source tabs must remain visible and restore after switching.
- Clean layout target: 1280×800 or larger; verify 1584×840 too.

## Review Focus

- Switching Discover → Installed must restore the exact native tabs/search/detail/playlist layout with no leftover inline styles.
- DesktopHut scene install must produce a folder Wallpaper Engine accepts (`project.json`, `scene.pkg`, existing `preview.jpg`, correct title).
- Use must not report success if the engine rejected the wallpaper; errors must be visible.
- Preview video failure must fall back to the thumbnail, not a blank drawer.
- Double-clicking Install or Use must not start duplicate downloads/applies.

---

### Task 1: Server preview, safe names, library manifest

**Files:**
- Modify: `serve.ps1`
- Create: `tests/api-smoke.ps1`

**Interfaces:**
- `Get-SafeName([string]$Name, [string]$Fallback='wallpaper') -> string`
- `Get-Library() -> @{ ok=$true; entries=@(); files=@() }`
- `Save-LibraryEntry([hashtable]$Entry) -> void`
- `Get-Preview([string]$Source, [string]$PageUrl) -> hashtable`
- `Save-Wallpaper(...)` returns `path, folder, name, title, type, bytes, existing`.

- [ ] **Step 1: Add the smoke test**

`tests/api-smoke.ps1` takes `-Port 17890`, checks `GET /api/status`, `GET /api/preview?source=motionbgs&page=...`, `GET /api/preview?source=desktophut&page=...`, and `GET /api/library`. It exits non-zero with a readable message on failure.

- [ ] **Step 2: Run it against the current server; expect preview/library 404**

Run: `powershell -ExecutionPolicy Bypass -File tests/api-smoke.ps1 -Port 17890`
Expected: FAIL on `/api/preview` or `/api/library`.

- [ ] **Step 3: Implement helpers and routes**

Add `Get-SafeName`, `Get-Library`/`Save-LibraryEntry` using `.cache\library.json`, and `Get-Preview`. Route GET `/api/preview` and `/api/library`. Add `type`, `folder`, `name`, `title`, and `entry` to `/api/download` responses.

- [ ] **Step 4: Run the smoke test**

Expected: PASS for preview (motionbgs `kind=video`, preview ends `.960x540.mp4`; desktophut `kind=scene`) and library (`entries` array).

- [ ] **Step 5: Commit**

```bash
git add serve.ps1 tests/api-smoke.ps1
git commit -m "feat: add preview metadata and library manifest"
```

### Task 2: DesktopHut scene ZIP installation

**Files:**
- Modify: `serve.ps1`
- Modify: `tests/api-smoke.ps1` (optional `-DownloadScene` switch)

**Interfaces:**
- `Install-DesktophutScene([string]$ZipUrl, [string]$Title, [string]$PageUrl) -> hashtable`
- `Save-Wallpaper` desktophut branch calls it when the page offers a ZIP.

- [ ] **Step 1: Add a scene download check (manual or `-DownloadScene`)**

Use the sample page `https://www.desktophut.com/samurai-under-red-moon-live-wallpaper-sji3`; assert the installed folder has `project.json`, `scene.pkg`, `preview.jpg`, and that `project.json` has the feed title and `preview: "preview.jpg"`.

- [ ] **Step 2: Implement ZIP extraction**

Download to a temp `.zip`, open with `System.IO.Compression.ZipFile`, validate `project.json` and `scene.pkg`, extract to a temp folder, copy `original-preview.jpg` (fallback `thumbnail.jpg`) to `preview.jpg`, patch `project.json` title/preview, and move/copy to `myprojects\<safe title>`. Support a direct MP4 entry as a video fallback.

- [ ] **Step 3: Run the scene install check**

Expected: folder exists, scene files valid, `/api/library` contains a `type: "scene"` entry.

- [ ] **Step 4: Commit**

```bash
git add serve.ps1 tests/api-smoke.ps1
git commit -m "feat: install DesktopHut scene packages"
```

### Task 3: Use endpoint and engine apply

**Files:**
- Modify: `serve.ps1`
- Modify: `tests/api-smoke.ps1`

**Interfaces:**
- `Use-Wallpaper([string]$Path) -> @{ ok=$true; applied=$true; path=...; engineRunning=$true }`
- `Ensure-Engine() -> bool`
- POST `/api/use` body `{ path }`.

- [ ] **Step 1: Add a failing test**

Post the installed sample path to `/api/use`; expect `ok:true, applied:true`. Also post a path outside `myprojects`; expect 400.

- [ ] **Step 2: Implement validation and CLI apply**

Resolve the full path, require it starts with `$MyProjects`, require `.mp4` or a scene `project.json`, ensure `wallpaper64` is running (start `launcher.exe` if not, wait up to 10s), run `wallpaper64.exe -control openWallpaper -file <path>`, capture exit code/stderr, and return success only on exit code 0.

- [ ] **Step 3: Run the use test**

Expected: PASS; the desktop wallpaper changes.

- [ ] **Step 4: Commit**

```bash
git add serve.ps1 tests/api-smoke.ps1
git commit -m "feat: apply installed wallpaper with Use"
```

### Task 4: Native menu compatibility and switching fix

**Files:**
- Modify: `we-inject/wallpaper-finder-we.js`

**Interfaces:**
- `resetNativeLayout()` clears old inline `width/maxWidth/minWidth/flex` from native source/search/buttons.
- `exitFreeMode()` calls `resetNativeLayout()` and closes the drawer.
- Delete `fitFreeLayout()` and its ResizeObserver/post-click calls.

- [ ] **Step 1: Write the failing switch check**

At 1584×840 and 1280×800: enter Discover, record tab widths; click Installed, record native tab/search/detail layout; enter Discover again. Expected before fix: Installed tab narrow/uneven, native controls missing or shifted.

- [ ] **Step 2: Remove inline layout mutations**

Keep only CSS `!important` rules. Do not hide `.controls`; keep Mobile/Displays/Settings. Make `.sourceBox` flex and its three children `flex:1 1 0`, with the Installed group's child `width:100%`. Add `body.wf-free-mode` width constraints with `calc(100vw - 36px)`.

- [ ] **Step 3: Reset on init/exit**

On script load and on every exit, clear inline styles that older versions may have left. Remove the fake Discover class, restore the search placeholder, and hide the custom grid/reload button.

- [ ] **Step 4: Verify switching**

Expected: three equal tabs in free mode; native controls visible; after Installed/Workshop the original native tabs, search, detail panel, and playlist return unchanged; repeat Discover twice with no drift.

- [ ] **Step 5: Commit**

```bash
git add we-inject/wallpaper-finder-we.js
git commit -m "fix: restore native menus when switching Discover"
```

### Task 5: Native preview drawer and install/use flow

**Files:**
- Modify: `we-inject/wallpaper-finder-we.js`

**Interfaces:**
- `ensureDrawer()`, `openPreview(item, card)`, `closePreview()`, `loadPreview(item)`, `installCurrent()`, `useCurrent()`, `hydrateLibrary()`.
- `state.installed` keyed by `itemKey`; `state.drawer = { item, card, preview, quality, installedPath, busy }`.

- [ ] **Step 1: Add failing UI checks**

Click a motionbgs card: expect a drawer with looping muted video, title, quality select, Install, disabled Use. Click a DesktopHut scene card: expect a poster/scene preview and one scene quality. Escape/backdrop closes.

- [ ] **Step 2: Implement drawer markup/CSS**

Native winter palette; 16:9 media; source badge; title; type; quality; status; Install; Use; source link; close. `role="dialog"`, `aria-modal="true"`, focus close on open, return focus on close. Video `autoplay loop muted playsinline`; fallback to thumbnail on error.

- [ ] **Step 3: Implement install/use**

Install POSTs `/api/download` with the selected quality, shows progress/status, marks the card saved on success, enables Use. Use POSTs `/api/use` with the installed path, shows Applied, and marks the card. Disable both while busy.

- [ ] **Step 4: Hydrate saved state**

On entering Discover, GET `/api/library`; mark cards by page key and normalized title. Keep saved state across searches/sorts.

- [ ] **Step 5: Verify**

Motionbgs: preview → 4K install → Use → card saved. DesktopHut: preview → scene install → Use → card saved. Reload UI and confirm saved cards remain. Escape/backdrop and focus work.

- [ ] **Step 6: Commit**

```bash
git add we-inject/wallpaper-finder-we.js
git commit -m "feat: add native preview, install, and use flow"
```

### Task 6: Standalone UI scene support and Use

**Files:**
- Modify: `public/app.js`
- Modify: `public/index.html`
- Modify: `public/style.css`

**Interfaces:**
- Saved bar gains `#useWallpaper`; `download()` stores `state.lastPath` and response `type`; Use POSTs `/api/use`.

- [ ] **Step 1: Add a failing check**

Download the DesktopHut sample in the standalone UI; expect success and a Use button, not an MP4 error.

- [ ] **Step 2: Implement response handling and Use**

Show scene/video type and folder/name; add Use button; disable while busy; toast errors. Keep the existing quality select.

- [ ] **Step 3: Verify**

Standalone scene download succeeds, Use applies it, and motionbgs still works.

- [ ] **Step 4: Commit**

```bash
git add public/app.js public/index.html public/style.css
git commit -m "feat: support scene installs and Use in standalone UI"
```

### Task 7: Docs, reinstall, end-to-end verification, private push

**Files:**
- Modify: `README.md`
- Reinstall: `we-inject/install.ps1`
- Commit/push: private repo

- [ ] **Step 1: Update README**

Document preview → Install → Use, DesktopHut scene folders, `/api/preview`, `/api/library`, `/api/use`, saved-state hydration, and the switching compatibility fix. Remove “scene .pkg out of scope.”

- [ ] **Step 2: Reinstall and restart**

Run `we-inject\install.ps1`, start the server, restart WE via `launcher.exe`, dismiss the Steam China dialog, collapse the Choose Display panel, and verify at 1280×800.

- [ ] **Step 3: Full manual pass**

Switch Installed → Discover → Workshop → Installed; search; sort; preview motionbgs; install 4K; Use; preview DesktopHut; install scene; Use; reload UI; confirm saved icons. Screenshot each key state.

- [ ] **Step 4: Commit and push**

```bash
git add -A
git commit -m "feat: complete free Discover preview/install/use marketplace flow"
git push origin main
```

## Self-Review

- Spec coverage: preview API (Task 1), scene install (Task 2), Use (Task 3), menu compatibility (Task 4), native drawer/hydration (Task 5), standalone (Task 6), docs/verification (Task 7).
- Type consistency: `state.installed`, `state.drawer`, `Get-Preview`, `Save-LibraryEntry`, `Use-Wallpaper`, `entry` response fields are used consistently.
- Review Focus tests are assigned to Tasks 2, 3, 4, and 5.
