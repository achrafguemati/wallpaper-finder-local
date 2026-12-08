/* Wallpaper Finder for Wallpaper Engine's Discover tab.
   Installed by wallpaper-finder\we-inject\install.ps1.

   The real Discover tab needs Steam, so this script keeps Angular on the
   installed source and fills the native browse page with free wallpapers
   from the local finder. The grid, captions, sizes, source tabs, search box
   and sort control are Wallpaper Engine's own; no web page or iframe is used. */
(function () {
  'use strict';

  var API = 'http://localhost:17890';
  var BMP = 'data:image/bmp;base64,Qk08AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABAAAAAAAAYAAAASCwAAEgsAAAAAAAAAAAAA/39vVAAA';
  var SOURCE_LABEL = { motionbgs: 'motionbgs', desktophut: 'DesktopHut' };

  var state = {
    active: false,
    items: [],
    trending: [],
    query: '',
    loading: false,
    req: 0,
    saved: {},
    downloading: {},
    sortLabel: '',
    sortDesc: true,
    placeholder: null,
    ignoreInput: false,
    forcePending: false
  };

  var styleEl = null;
  var grid = null;
  var reloadWrap = null;
  var discoverTab = null;
  var searchTimer = 0;
  var enterTries = 0;
  var hostObserver = null;

  function q(sel, root) { return (root || document).querySelector(sel); }
  function qa(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function make(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function log() {
    try {
      var args = Array.prototype.slice.call(arguments);
      args.unshift('[wallpaper-finder]');
      console.log.apply(console, args);
    }
    catch (e) { }
  }

  // ---------------------------------------------------------------- local API

  function api(path, opts) {
    opts = opts || {};
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      var method = opts.method || 'GET';
      xhr.open(method, API + path, true);
      if (method === 'POST') xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.onreadystatechange = function () {
        if (xhr.readyState !== 4) return;
        var data = {};
        try { data = xhr.responseText ? JSON.parse(xhr.responseText) : {}; } catch (e) { }
        if (xhr.status >= 200 && xhr.status < 300 && data.ok !== false) resolve(data);
        else reject(new Error(data.error || ('Request failed (' + xhr.status + ')')));
      };
      xhr.onerror = function () { reject(new Error('Cannot reach localhost:17890')); };
      xhr.send(opts.body || null);
    });
  }

  function thumbUrl(url) {
    return API + '/api/thumb?u=' + encodeURIComponent(url);
  }

  function itemKey(item) {
    return item.page || (item.source + '|' + item.title);
  }

  function normalize(item, index) {
    return {
      title: String((item && item.title) || 'Untitled wallpaper').trim(),
      source: String((item && item.source) || 'free'),
      page: String((item && item.page) || ''),
      thumb: String((item && item.thumb) || ''),
      index: index
    };
  }

  // ---------------------------------------------------------------- appearance

  function ensureStyle() {
    if (styleEl && document.documentElement.contains(styleEl)) return;
    styleEl = document.getElementById('wf-free-style');
    if (styleEl) return;

    styleEl = document.createElement('style');
    styleEl.id = 'wf-free-style';
    styleEl.textContent = [
      /* native page only: keep tabs/search, hide installed-only furniture */
      'body.wf-free-mode #WallpaperBrowseInner1,',
      'body.wf-free-mode .browseWallpaperGridView > wallpaper-thumbnail,',
      'body.wf-free-mode .emptyGrid,',
      'body.wf-free-mode .browseWallpaperDetailView,',
      'body.wf-free-mode .browseWallpaperGridPlaylistParent,',
      'body.wf-free-mode .browseWallpaperPagination,',
      'body.wf-free-mode .browseFolderNavigation,',
      'body.wf-free-mode .browseWallpaperFilter,',
      'body.wf-free-mode .browseWallpaperSearchContainer .filterBtn',
      '{display:none!important}',

      /* the native grid host is flex-column; this is the wrapping grid */
      '#wf-free-grid{min-height:0}',
      '#wf-free-grid > .wf-card{aspect-ratio:16/9;cursor:pointer}',
      '#wf-free-grid > .wf-card.wf-noimg{background-color:#162a3a}',
      '#wf-free-grid > .wf-card .wf-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '#wf-free-grid > .wf-card:focus-visible{outline:2px solid #6ea0b9;outline-offset:-2px}',
      '#wf-free-grid > .wf-card.wf-busy{opacity:.7;pointer-events:none}',
      '#wf-free-grid > .wf-card.wf-busy .wallpaperInfo{display:initial}',
      '#wf-free-grid > .wf-card.wf-saved .caption{background:rgba(0,0,0,.5)}',
      '#wf-free-grid > .wf-card .wf-placeholder{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);font-size:28px;color:rgba(255,255,255,.25)}',

      /* native-toolbar sized status / error */
      '#wf-free-grid > .wf-status{flex:1 1 100%;min-height:240px;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;text-align:center;color:rgba(255,255,255,.72);font-size:14px;line-height:1.5}',
      '#wf-free-grid > .wf-status.error{color:#f0b8b8}',
      '#wf-free-grid > .wf-status .wf-retry{height:32px;margin-top:14px;padding:0 14px;border-radius:0;background:#4f88a5;border:1px solid #6ea0b9;color:#fff}',

      /* a single native-styled reload control appears after a download */
      '#wf-reload-wrap{display:none;align-items:center;margin-left:8px}',
      'body.wf-free-mode #wf-reload-wrap{display:flex}',
      '#wf-reload-wrap .wf-reload-btn{height:34px;display:inline-flex;align-items:center;justify-content:center;padding:0 12px;border-radius:0;background:#4f88a5;border:1px solid #6ea0b9;color:#fff;font-size:13px;text-decoration:none}',
      '#wf-reload-wrap .wf-reload-btn .fas{margin-right:6px}',
      '#wf-reload-wrap .wf-reload-btn:hover{background:#6ea0b9;color:#fff}',
      '#wf-reload-wrap .wf-reload-btn.wf-disabled{opacity:.6;pointer-events:none}',

      /* make Discover look like the selected native source tab */
      'body.wf-free-mode .browserSourceButton.sourceOverrideActive:not(.wf-discover-tab){background:#101c26!important;color:inherit!important;border-color:#6ea0b9!important;top:2px!important;padding:2px 4px 0!important;bottom:auto!important}',
      'body.wf-free-mode .browserSourceButton.wf-discover-tab{background:#6ea0b9!important;color:#fff!important;border-color:#6ea0b9!important;top:0!important;padding:2px 4px!important;bottom:1px!important}',

      /* keep the native toolbar and grid inside the real window even when
         Wallpaper Engine's page layout is wider than the visible viewport */
      'body.wf-free-mode .browseWallpaperSourceContainer,body.wf-free-mode .browseWallpaperSearchContainer{width:calc(100vw - 36px)!important;max-width:calc(100vw - 36px)!important;box-sizing:border-box!important}',
      'body.wf-free-mode .browseWallpaperBrowseContainerLeft,body.wf-free-mode .browseWallpaperBrowseContainerLeftTop,body.wf-free-mode .browseWallpaperGridParent,body.wf-free-mode .browseWallpaperGridAndNavigationView,body.wf-free-mode .browseWallpaperGridView,body.wf-free-mode #wf-free-grid{max-width:calc(100vw - 36px)!important;min-width:0!important}',
      'body.wf-free-mode .browseWallpaperBrowseContainerLeft{overflow:hidden!important}',

      /* Discover does not need the monitor/display picker. Hide the controls
         row and let the source tabs use the full width instead of letting the
         native display panel widen the page to ~1010px. */
      'body.wf-free-mode .browseWallpaperSourceContainer .controls{display:none!important}',
      'body.wf-free-mode .browseWallpaperSourceContainer .sourceBox{display:flex!important;width:100%!important;max-width:100%!important;flex:1 1 auto!important}',
      'body.wf-free-mode .browseWallpaperSourceContainer .sourceBox>.browserSourceGroupButton,body.wf-free-mode .browseWallpaperSourceContainer .sourceBox>.browserSourceButton{flex:1 1 0!important;width:auto!important;min-width:0!important}',
      'body.wf-free-mode .browseWallpaperSourceContainer .browserSourceGroupButton>.browserSourceButton{width:100%!important}',

      /* compact search/sort controls for narrow windows */
      '@media (max-width:1100px){',
      'body.wf-free-mode .browseWallpaperSourceContainer,body.wf-free-mode .browseWallpaperSearchContainer{max-width:100%!important;overflow:hidden!important}',
      'body.wf-free-mode .browseWallpaperSourceContainer .browserSourceGroupButton{width:33.333%!important;min-width:0!important}',
      'body.wf-free-mode .browseWallpaperSourceContainer .browserSourceGroupButton>.browserSourceButton{width:100%!important}',
      'body.wf-free-mode .browseWallpaperSourceContainer .browserSourceButton{width:33.333%!important;min-width:0!important;flex:1 1 0!important;padding-left:2px!important;padding-right:2px!important;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      'body.wf-free-mode .browseWallpaperSearchContainerSearchField{width:180px!important;flex:0 0 180px!important}',
      'body.wf-free-mode .browseWallpaperSearchContainerSort>droplist{width:140px!important}',
      'body.wf-free-mode .browseWallpaperSearchContainerSort>droplist .dropdown-toggle{overflow:hidden;text-overflow:ellipsis}',
      'body.wf-free-mode .browseWallpaperBrowseContainerLeft,body.wf-free-mode .browseWallpaperBrowseContainerLeftTop,body.wf-free-mode .browseWallpaperGridParent,body.wf-free-mode .browseWallpaperGridAndNavigationView,body.wf-free-mode .browseWallpaperGridView{min-width:0!important;max-width:100%!important;overflow:hidden!important}',
      'body.wf-free-mode #wf-free-grid{max-width:100%!important;overflow-x:hidden!important}',
      '}'
    ].join('');
    (document.head || document.documentElement).appendChild(styleEl);
  }

  // ---------------------------------------------------------------- source tabs

  function findDiscoverTab() {
    var tabs = qa('.browserSourceButton');
    for (var i = 0; i < tabs.length; i++) {
      var click = tabs[i].getAttribute('ng-click') || '';
      if (click.indexOf("'explore'") !== -1 || click.indexOf('"explore"') !== -1) return tabs[i];
    }
    return null;
  }

  function findInstalledTab() {
    var tabs = qa('.browserSourceButton');
    for (var i = 0; i < tabs.length; i++) {
      var click = tabs[i].getAttribute('ng-click') || '';
      if (click.indexOf('setListSourceInstalled') !== -1 ||
          click.indexOf("'installed'") !== -1 ||
          click.indexOf('"installed"') !== -1) return tabs[i];
    }
    return null;
  }

  function markDiscoverTab(tab) {
    if (discoverTab) discoverTab.classList.remove('wf-discover-tab');
    discoverTab = tab || findDiscoverTab();
    if (discoverTab) discoverTab.classList.add('wf-discover-tab');
  }

  // ---------------------------------------------------------------- grid + cards

  function copyHostClasses() {
    if (!grid) return;
    var host = document.getElementById('WallpaperBrowseInner1');
    var cls = host ? host.className : 'wallpaperBrowseInner browseViewSizeLarge';
    cls = String(cls || '').replace(/\bwf-free-grid\b/g, '').replace(/\s+/g, ' ').trim();
    if (cls.indexOf('wallpaperBrowseInner') === -1) cls += ' wallpaperBrowseInner';
    if (!/browseViewSize/.test(cls)) cls += ' browseViewSizeLarge';
    grid.className = cls + ' wf-free-grid';

    if (host && window.MutationObserver) {
      if (hostObserver) hostObserver.disconnect();
      hostObserver = new MutationObserver(function () {
        if (state.active) copyHostClasses();
      });
      hostObserver.observe(host, { attributes: true, attributeFilter: ['class'] });
    }
  }

  function ensureGrid() {
    var view = q('.browseWallpaperGridView');
    if (!view) return null;
    if (!grid || !document.documentElement.contains(grid)) {
      grid = make('div');
      grid.id = 'wf-free-grid';
      view.appendChild(grid);
    }
    copyHostClasses();
    return grid;
  }

  function ensureReloadButton() {
    if (reloadWrap && document.documentElement.contains(reloadWrap)) return reloadWrap;
    var bar = q('.browseWallpaperSearchContainer');
    if (!bar) return null;

    reloadWrap = make('div');
    reloadWrap.id = 'wf-reload-wrap';

    var button = make('a', 'btn btn-primary wf-reload-btn');
    button.setAttribute('role', 'button');
    button.setAttribute('tabindex', '0');
    button.title = 'Reload Wallpaper Engine to show downloaded wallpapers';
    button.appendChild(make('span', 'fas fa-sync-alt'));
    button.appendChild(make('span', 'wf-reload-label', 'Reload'));

    function reload(ev) {
      if (ev) { ev.preventDefault(); ev.stopPropagation(); }
      if (button.classList.contains('wf-disabled')) return;
      button.classList.add('wf-disabled');
      q('.wf-reload-label', button).textContent = 'Reloading...';
      api('/api/reload', { method: 'POST' }).catch(function (err) {
        button.classList.remove('wf-disabled');
        q('.wf-reload-label', button).textContent = 'Reload';
        button.title = 'Reload failed: ' + err.message;
        log('reload failed', err.message);
      });
    }

    button.addEventListener('click', reload);
    button.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') reload(ev);
    });
    reloadWrap.appendChild(button);

    var fill = q('.browseWallpaperSearchContainerFill', bar);
    if (fill) bar.insertBefore(reloadWrap, fill);
    else bar.appendChild(reloadWrap);
    return reloadWrap;
  }

  function showReloadButton(show) {
    var wrap = ensureReloadButton();
    if (!wrap) return;
    wrap.style.display = (show && state.active) ? 'flex' : 'none';
  }

  function hasSaved() {
    for (var key in state.saved) {
      if (Object.prototype.hasOwnProperty.call(state.saved, key)) return true;
    }
    return false;
  }

  function setStatus(text, kind, retry) {
    if (!grid) return;
    grid.innerHTML = '';
    if (!text) return;

    var status = make('div', 'wf-status' + (kind ? ' ' + kind : ''));
    status.appendChild(make('div', '', text));
    if (retry) {
      var tryAgain = make('button', 'btn btn-primary wf-retry', 'Retry');
      tryAgain.type = 'button';
      tryAgain.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        retry();
      });
      status.appendChild(tryAgain);
    }
    grid.appendChild(status);
  }

  function sortedItems() {
    var items = state.items.slice();
    var label = (state.sortLabel || '').toLowerCase();
    var byTitle = label.indexOf('name') !== -1 || label.indexOf('title') !== -1 ||
      label.indexOf('alphabet') !== -1 || label.indexOf('a-z') !== -1;

    if (byTitle) {
      items.sort(function (a, b) {
        return a.title.toLowerCase().localeCompare(b.title.toLowerCase());
      });
      if (state.sortDesc) items.reverse();
    }
    else if (!state.sortDesc) {
      items.reverse();
    }
    return items;
  }

  function syncSortFromUi() {
    if (!state.active) return;
    var root = q('.browseWallpaperSearchContainerSort');
    if (!root) return;

    var button = q('droplist button', root);
    if (button) {
      var label = (button.textContent || '').replace(/\s+/g, ' ').trim();
      if (label) state.sortLabel = label;
    }

    var direction = q('.sortDirection', root);
    if (direction) {
      var clue = (direction.className || '') + ' ' + (direction.innerHTML || '') + ' ' + (direction.textContent || '');
      if (/sort-up|triangle-top|arrow-up|chevron-up|\u25b2|\u2191/i.test(clue)) state.sortDesc = false;
      else if (/sort-down|triangle-bottom|arrow-down|chevron-down|\u25bc|\u2193/i.test(clue)) state.sortDesc = true;
    }
    render();
  }

  function ensureSaveIcon(icons) {
    if (!icons || q('.statusIconInstalled', icons)) return;
    icons.appendChild(make('span', 'fas fa-save statusIconInstalled wallpaperStatusIcon galleryTooltipInstalled'));
  }

  function makeCard(item) {
    var key = itemKey(item);
    var saved = !!state.saved[key];
    var card = make('div', 'browseWallpaperImage installed wf-card' + (saved ? ' wf-saved' : ''));
    card.setAttribute('role', 'button');
    card.setAttribute('tabindex', '0');
    card.setAttribute('data-source', item.source);
    card.setAttribute('aria-label', item.title + ' - free wallpaper from ' + (SOURCE_LABEL[item.source] || item.source));
    card.title = item.title + '  |  ' + (SOURCE_LABEL[item.source] || item.source) + '  |  click to download';

    if (item.thumb) {
      card.style.backgroundImage = 'url("' + thumbUrl(item.thumb).replace(/"/g, '%22') + '")';
    }
    else {
      card.classList.add('wf-noimg');
      card.appendChild(make('span', 'fas fa-image wf-placeholder'));
    }

    var translucent = make('img', 'translucentBox');
    translucent.src = BMP;
    translucent.alt = '';
    card.appendChild(translucent);

    var icons = make('div', 'icons');
    if (saved) {
      icons.classList.add('showGalleryTooltipInstalled');
      ensureSaveIcon(icons);
    }
    card.appendChild(icons);

    var info = make('div', 'wallpaperInfo');
    var caption = make('div', 'caption');
    var captionRow = make('div');
    var title = make('div', 'wf-title', item.title);
    captionRow.appendChild(title);
    caption.appendChild(captionRow);
    info.appendChild(caption);
    card.appendChild(info);

    card.appendChild(make('div', 'selectBorder'));

    card.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      download(item, card, title);
    });
    card.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        download(item, card, title);
      }
    });
    card.addEventListener('contextmenu', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
    });

    return card;
  }

  function render() {
    if (!state.active) return;
    grid = ensureGrid();
    if (!grid) return;

    var items = sortedItems();
    if (!items.length) {
      setStatus(state.query ? 'No free wallpapers found for "' + state.query + '".' : 'No free wallpapers found.');
      return;
    }

    grid.innerHTML = '';
    var fragment = document.createDocumentFragment();
    items.forEach(function (item) { fragment.appendChild(makeCard(item)); });
    grid.appendChild(fragment);
  }

  // ---------------------------------------------------------------- data

  function loadTrending(force) {
    if (!force && state.trending.length) {
      state.items = state.trending.slice();
      render();
      return;
    }

    var request = ++state.req;
    state.loading = true;
    setStatus('Loading free wallpapers...');

    api('/api/discover?topic=trending' + (force ? '&refresh=1' : ''))
      .then(function (data) {
        if (request !== state.req || !state.active) return;
        var items = (data.results || []).map(normalize);
        state.trending = items;
        state.items = items.slice();
        state.loading = false;
        render();
        log('trending loaded', items.length);
      })
      .catch(function (err) {
        if (request !== state.req || !state.active) return;
        state.loading = false;
        setStatus('The free wallpaper service is offline. Start wallpaper-finder (start.cmd), then retry.', 'error', function () {
          loadTrending(true);
        });
        log('trending failed', err.message);
      });
  }

  function runSearch(value) {
    if (!state.active) return;
    var query = String(value == null ? '' : value).trim();
    state.query = query;

    if (!query) {
      state.req++;
      if (state.trending.length) {
        state.items = state.trending.slice();
        state.loading = false;
        render();
      }
      else {
        loadTrending(false);
      }
      return;
    }

    var request = ++state.req;
    state.loading = true;
    setStatus('Searching motionbgs + DesktopHut...');

    api('/api/search', { method: 'POST', body: JSON.stringify({ q: query, source: 'all' }) })
      .then(function (data) {
        if (request !== state.req || !state.active) return;
        var items = (data.results || []).map(normalize);
        state.items = items;
        state.loading = false;
        render();
        log('search loaded', query, items.length);
      })
      .catch(function (err) {
        if (request !== state.req || !state.active) return;
        state.loading = false;
        setStatus('Search failed: ' + err.message, 'error', function () { runSearch(query); });
        log('search failed', err.message);
      });
  }

  // ---------------------------------------------------------------- download

  function download(item, card, titleEl) {
    var key = itemKey(item);
    if (state.downloading[key]) return;

    state.downloading[key] = true;
    card.classList.add('wf-busy');
    titleEl.textContent = 'Downloading...';

    api('/api/download', {
      method: 'POST',
      body: JSON.stringify({
        source: item.source,
        page: item.page,
        title: item.title,
        quality: '2160p'
      })
    }).then(function (data) {
      delete state.downloading[key];
      state.saved[key] = true;
      card.classList.remove('wf-busy');
      card.classList.add('wf-saved');
      var icons = q('.icons', card);
      if (icons) {
        icons.classList.add('showGalleryTooltipInstalled');
        ensureSaveIcon(icons);
      }
      titleEl.textContent = data && data.existing ? 'Already in myprojects' : 'Saved to myprojects';
      setTimeout(function () {
        if (document.documentElement.contains(titleEl)) titleEl.textContent = item.title;
      }, 3500);
      showReloadButton(true);
      log('saved', data && data.name, data && data.mb);
    }).catch(function (err) {
      delete state.downloading[key];
      card.classList.remove('wf-busy');
      titleEl.textContent = 'Download failed';
      setTimeout(function () {
        if (document.documentElement.contains(titleEl)) titleEl.textContent = item.title;
      }, 5000);
      log('download failed', item.title, err.message);
    });
  }

  // ---------------------------------------------------------------- entry / exit

  function fireInput(input) {
    try {
      var event = document.createEvent('HTMLEvents');
      event.initEvent('input', true, false);
      input.dispatchEvent(event);
    }
    catch (e) { }
  }

  function setInputValue(input, value) {
    if (!input) return;
    state.ignoreInput = true;
    input.value = value;
    fireInput(input);
    state.ignoreInput = false;
  }

  function fitFreeLayout() {
    if (!state.active) return;
    var client = q('.clientArea');
    var width = client ? Math.round(client.getBoundingClientRect().width) : 0;
    if (!width) width = Math.max(320, window.innerWidth - 36);

    ['.browseWallpaperSourceContainer', '.browseWallpaperSearchContainer'].forEach(function (sel) {
      var el = q(sel);
      if (!el) return;
      el.style.width = width + 'px';
      el.style.maxWidth = width + 'px';
      el.style.minWidth = '0';
      el.style.flexShrink = '1';
    });

    var controls = q('.browseWallpaperSourceContainer .controls');
    if (controls) {
      controls.style.width = '100%';
      controls.style.maxWidth = '100%';
      controls.style.minWidth = '0';
    }

    var buttons = document.querySelectorAll('.browseWallpaperSourceContainer .browserSourceButton');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].style.width = '33.333%';
      buttons[i].style.minWidth = '0';
      buttons[i].style.flex = '1 1 0';
    }

    var gridEl = q('#wf-free-grid');
    if (gridEl) gridEl.style.maxWidth = width + 'px';
  }

  function enterFreeMode(tab) {
    if (state.active) return;

    var bar = q('.browseWallpaperSearchContainer');
    var barVisible = !!(bar && (bar.offsetWidth || bar.offsetHeight || bar.getClientRects().length));
    var view = q('.browseWallpaperGridView');

    if (!barVisible || !view) {
      if (enterTries++ >= 30) {
        log('could not open the native browse page');
        return;
      }
      var installed = findInstalledTab();
      if (!barVisible && installed && !state.forcePending) {
        // Discover was clicked while another source was selected. Let the
        // native Installed tab win once, then take over its layout.
        state.forcePending = true;
        installed.click();
        setTimeout(function () {
          state.forcePending = false;
          enterFreeMode(tab);
        }, 300);
      }
      else {
        setTimeout(function () { enterFreeMode(tab); }, 200);
      }
      return;
    }

    enterTries = 0;
    ensureStyle();
    state.active = true;
    state.query = '';
    document.body.classList.add('wf-free-mode');
    markDiscoverTab(tab);

    grid = ensureGrid();
    if (grid) {
      grid.style.display = '';
      copyHostClasses();
    }
    ensureReloadButton();
    showReloadButton(hasSaved());

    var input = q('#browseSearchFilterText');
    if (input) {
      if (state.placeholder == null) state.placeholder = input.getAttribute('placeholder') || '';
      input.setAttribute('placeholder', 'Search free wallpapers...');
      setInputValue(input, '');
    }

    if (state.trending.length) {
      state.items = state.trending.slice();
      render();
    }
    else {
      loadTrending(false);
    }

    fitFreeLayout();
    [0, 120, 400].forEach(function (delay) {
      setTimeout(function () { if (state.active) fitFreeLayout(); }, delay);
    });
    log('free discover opened');
  }

  function exitFreeMode() {
    if (!state.active) return;
    state.active = false;
    state.req++;
    document.body.classList.remove('wf-free-mode');
    if (discoverTab) discoverTab.classList.remove('wf-discover-tab');
    if (grid) grid.style.display = 'none';
    if (reloadWrap) reloadWrap.style.display = 'none';

    var input = q('#browseSearchFilterText');
    if (input) {
      setInputValue(input, '');
      if (state.placeholder != null) input.setAttribute('placeholder', state.placeholder);
    }
    state.query = '';
    clearTimeout(searchTimer);
    log('free discover closed');
  }

  // ---------------------------------------------------------------- native events

  function onDocumentClick(event) {
    var target = event.target;
    if (!target || !target.closest) return;

    var tab = target.closest('.browserSourceButton');
    if (tab) {
      var click = tab.getAttribute('ng-click') || '';
      if (click.indexOf("'explore'") !== -1 || click.indexOf('"explore"') !== -1) {
        event.preventDefault();
        event.stopPropagation();
        if (event.stopImmediatePropagation) event.stopImmediatePropagation();
        enterFreeMode(tab);
        return;
      }
      if (state.active) exitFreeMode();
      return;
    }

    if (state.active && target.closest('.browseWallpaperSourceContainer')) {
      // Installed, Workshop, or the monitor/source dropdown: return to native.
      exitFreeMode();
    }

    if (state.active && (target.closest('.browseWallpaperSearchContainerSort') || target.closest('.dropdown-menu'))) {
      setTimeout(syncSortFromUi, 150);
    }

    if (state.active && target.closest('.browseWallpaperSearchContainer') && target.closest('.btn-danger')) {
      // Native clear button empties ng-model without firing 'input' here.
      setTimeout(function () {
        var input = q('#browseSearchFilterText');
        if (state.active && input) runSearch(input.value);
      }, 80);
    }

    if (state.active) {
      // The display-picker bar can change the available page width without
      // resizing the window; re-fit after any click that closes it.
      setTimeout(function () { if (state.active) fitFreeLayout(); }, 120);
    }
  }

  function onDocumentInput(event) {
    if (!state.active || state.ignoreInput) return;
    if (!event.target || event.target.id !== 'browseSearchFilterText') return;

    var value = event.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () { runSearch(value); }, 450);
  }

  function onDocumentKeyDown(event) {
    if (!state.active) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      if (event.stopImmediatePropagation) event.stopImmediatePropagation();
      var input = q('#browseSearchFilterText');
      if (input && input.value) {
        setInputValue(input, '');
        runSearch('');
      }
      else {
        exitFreeMode();
      }
      return;
    }

    if (event.key === 'Enter' && event.target && event.target.id === 'browseSearchFilterText') {
      event.preventDefault();
      clearTimeout(searchTimer);
      runSearch(event.target.value);
    }
  }

  function onHashChange() {
    if (state.active && location.hash.indexOf('browsewallpapers') === -1) exitFreeMode();
  }

  // ---------------------------------------------------------------- start

  function init() {
    ensureStyle();
    document.addEventListener('click', onDocumentClick, true);
    document.addEventListener('input', onDocumentInput, true);
    document.addEventListener('keydown', onDocumentKeyDown, true);
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('resize', function () { if (state.active) fitFreeLayout(); });

    if (window.ResizeObserver) {
      var client = q('.clientArea');
      if (client) {
        var layoutObserver = new ResizeObserver(function () {
          if (state.active) fitFreeLayout();
        });
        layoutObserver.observe(client);
        window.__wfLayoutObserver = layoutObserver;
      }
    }

    window.__wf = {
      enter: enterFreeMode,
      exit: exitFreeMode,
      search: runSearch,
      state: state,
      render: render
    };
    log('native Discover script ready');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
