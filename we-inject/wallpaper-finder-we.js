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
    page: 1,
    hasMore: false,
    mode: 'trending',
    topic: 'trending',
    searchQuery: '',
    seenKey: '',
    seenSet: null,
    loading: false,
    req: 0,
    saved: {},
    installed: {},
    libraryFiles: [],
    downloading: {},
    drawer: null,
    sortLabel: '',
    sortDesc: true,
    placeholder: null,
    ignoreInput: false,
    forcePending: false
  };

  var styleEl = null;
  var grid = null;
  var layoutEl = null;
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
      xhr.onerror = function () { reject(new Error('Cannot reach the local helper. Run setup.cmd once, then retry.')); };
      xhr.send(opts.body || null);
    });
  }

  function thumbUrl(url) {
    if (!url) return '';
    url = String(url);
    // Thumbnails load straight from the source CDNs now that browsing is
    // in-page; the helper proxy remains only for relative/odd URLs.
    if (/^https?:\/\//i.test(url)) return url;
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

  // ------------------------------------------------------- direct browsing
  // Browsing (feed / search / preview metadata) runs in-page: WE's CEF
  // permits cross-origin fetch+read from wpx.internal (spike-proved), so
  // motionbgs + DesktopHut are fetched and parsed here. The local helper
  // remains the fallback when a direct fetch fails or comes back empty,
  // and stays mandatory for installs/applies (disk writes + WE CLI).

  function fetchText(url, timeoutMs) {
    timeoutMs = timeoutMs || 40000;
    var ctrl = ('AbortController' in window) ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) { } }, timeoutMs) : 0;
    var opts = {};
    if (ctrl) opts.signal = ctrl.signal;
    try { opts.cache = 'no-store'; } catch (e) { }
    return fetch(url, opts).then(function (res) {
      if (timer) clearTimeout(timer);
      if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
      return res.text();
    }).catch(function (err) {
      if (timer) clearTimeout(timer);
      throw err;
    });
  }

  function parseMotionBgs(html) {
    var out = [], seen = {}, re = /<a\s+title="([^"]+)"\s+href=(\/[^ >]+)>([\s\S]*?)<\/a>/gi, m;
    while ((m = re.exec(html))) {
      var href = m[2].trim();
      if (!/^\/[a-z0-9][a-z0-9-]+$/.test(href) || seen[href]) continue;
      seen[href] = 1;
      var body = m[3];
      var tm = body.match(/class=ttl>([^<]+)</);
      var title = tm ? tm[1] : m[1].replace(/\s+live wallpaper\s*$/i, '');
      var thumb = '';
      var im = body.match(/src=([^ >"]+\.(?:jpg|jpeg|png|webp))/i);
      if (im) {
        var s = im[1];
        if (/^https?:\/\//i.test(s)) thumb = s;
        else if (s.charAt(0) === '/') thumb = 'https://motionbgs.com' + s;
        else thumb = 'https://motionbgs.com/' + s;
        thumb = thumb.replace('/364x205/', '/546x308/');
      }
      out.push({ source: 'motionbgs', title: title.trim(), page: 'https://motionbgs.com' + href, thumb: thumb });
    }
    return out;
  }

  function parseDesktophut(html) {
    var out = [], seen = {}, re = /<a href="(\/[^"]+)" class="wallpaper-card" title="([^"]+)"[^>]*>([\s\S]{0,1200}?<img[^>]*?src="([^"]+)")/gi, m;
    while ((m = re.exec(html))) {
      var href = m[1];
      if (/^\/(popular|latest|new|tag|category|search|ai-|wallpaper-editor)/.test(href) || seen[href]) continue;
      seen[href] = 1;
      var title = m[2].replace(/\s*[-\u2013\u2014]\s*animated wallpaper\s*$/i, '').trim();
      var src = m[4] || '';
      var thumb = /^https?:\/\//i.test(src) ? src : (src.charAt(0) === '/' ? 'https://www.desktophut.com' + src : src);
      out.push({ source: 'desktophut', title: title, page: 'https://www.desktophut.com' + href, thumb: thumb });
    }
    return out;
  }

  function mergeFeeds(a, b, limit) {
    var out = [], i = 0, j = 0;
    a = a || []; b = b || [];
    while (out.length < limit && (i < a.length || j < b.length)) {
      if (i < a.length) out.push(a[i++]);
      if (out.length >= limit) break;
      if (j < b.length) out.push(b[j++]);
    }
    return out;
  }

  function fetchParsed(url, parser, label) {
    return fetchText(url).then(function (html) {
      return parser(html);
    }).catch(function (err) {
      log('direct fetch failed', label || url, err && err.message);
      return [];
    });
  }

  var DIRECT_TAGS = ['anime', 'games', 'nature', 'cars', 'space', 'cyberpunk'];
  var DIRECT_MOTION_TAGS = { anime: 'anime', games: 'games', nature: 'nature', cars: 'car', space: 'space', cyberpunk: 'cyberpunk' };
  var DIRECT_HUT_TAGS = { cars: 'car', movies: 'movie' };
  var DIRECT_SEARCH_MAP = { games: 'game', movies: 'movie', cars: 'car' };

  function directDiscover(topic, page) {
    var motionUrl = '', hutUrl = '', motionSkip = false;
    if (topic === 'trending') {
      if (page === 1) {
        motionUrl = 'https://motionbgs.com/';
        hutUrl = 'https://www.desktophut.com/popular-live-wallpapers';
      }
      else {
        var tag = DIRECT_TAGS[(page - 2) % DIRECT_TAGS.length];
        var tagPage = Math.floor((page - 2) / DIRECT_TAGS.length) + 2;
        motionUrl = 'https://motionbgs.com/tag:' + (DIRECT_MOTION_TAGS[tag] || tag) + '/' + tagPage + '/';
        hutUrl = 'https://www.desktophut.com/popular-live-wallpapers?page=' + page;
      }
    }
    else if (page === 1) {
      var q = DIRECT_SEARCH_MAP[topic] || topic;
      motionUrl = 'https://motionbgs.com/search?q=' + encodeURIComponent(q);
      hutUrl = 'https://www.desktophut.com/search?q=' + encodeURIComponent(q);
    }
    else {
      if (topic === 'movies') motionSkip = true;
      else motionUrl = 'https://motionbgs.com/tag:' + (DIRECT_MOTION_TAGS[topic] || topic) + '/' + page + '/';
      hutUrl = 'https://www.desktophut.com/tag/' + encodeURIComponent(DIRECT_HUT_TAGS[topic] || topic) + '?page=' + page;
    }

    var motionP = motionSkip ? Promise.resolve([]) : fetchParsed(motionUrl, parseMotionBgs, 'motionbgs discover');
    var hutP = fetchParsed(hutUrl, parseDesktophut, 'desktophut discover');
    return Promise.all([motionP, hutP]).then(function (r) {
      var motion = r[0], hut = r[1];
      if (topic === 'trending' && page === 1) { motion = motion.slice(0, 26); hut = hut.slice(0, 14); }
      else if (page === 1) { motion = motion.slice(0, 20); hut = hut.slice(0, 16); }
      return { results: mergeFeeds(motion, hut, 36), hasMore: (motion.length + hut.length) >= 20 };
    });
  }

  function directSearch(query, page) {
    var enc = encodeURIComponent(query);
    var motionP = page === 1
      ? fetchParsed('https://motionbgs.com/search?q=' + enc, parseMotionBgs, 'motionbgs search')
      : Promise.resolve([]);
    var hutUrl = 'https://www.desktophut.com/search?q=' + enc + (page > 1 ? '&page=' + page : '');
    return Promise.all([motionP, fetchParsed(hutUrl, parseDesktophut, 'desktophut search')]).then(function (r) {
      return { results: mergeFeeds(r[0], r[1], 36), hasMore: r[1].length >= 12 };
    });
  }

  function directPreview(item) {
    if (item.source === 'motionbgs') {
      if (!/^https:\/\/motionbgs\.com\//.test(item.page || '')) return Promise.reject(new Error('bad motionbgs page URL'));
      return fetchText(item.page).then(function (html) {
        var mm = html.match(/https?:\/\/motionbgs\.com\/media\/(\d+)\/([a-z0-9-]+)\.(?:960x540|1920x1080|3840x2160)\.mp4/);
        var preview = mm
          ? 'https://motionbgs.com/media/' + mm[1] + '/' + mm[2] + '.960x540.mp4'
          : (html.match(/https?:\/\/motionbgs\.com\/media\/[^"'\s<>]+\.mp4/) || [''])[0];
        var poster = (html.match(/https?:\/\/motionbgs\.com\/i\/c\/[^"'\s<>]+\.(?:jpg|jpeg|png|webp)/) || [''])[0];
        return { kind: 'video', preview: preview, poster: poster, qualities: defaultQualities('motionbgs') };
      });
    }
    if (item.source === 'desktophut') {
      if (!/^https:\/\/www\.desktophut\.com\//.test(item.page || '')) return Promise.reject(new Error('bad desktophut page URL'));
      return fetchText(item.page).then(function (html) {
        var preview = (html.match(/https?:\/\/desktophut\.com\/previews\/[^"'\s<>]+\.mp4/) || [''])[0];
        var poster = (html.match(/https?:\/\/desktophut\.com\/(?:thumbnails|previews|images)\/[^"'\s<>]+\.(?:jpg|jpeg|png|webp)/) || [''])[0];
        var hasZip = /(?:www\.|media\.)?desktophut\.com\/files\/[^"'\s<>]+\.zip/.test(html);
        var hasMp4 = /media\.desktophut\.com\/files\/[^"'\s<>]+\.mp4/.test(html);
        var kind = hasZip ? 'scene' : (hasMp4 ? 'video' : 'scene');
        return { kind: kind, preview: preview, poster: poster, qualities: defaultQualities('desktophut') };
      });
    }
    return Promise.reject(new Error('unknown source'));
  }

  function dedupeForPage(key, items, page) {
    if (state.seenKey !== key || page === 1) { state.seenKey = key; state.seenSet = new Set(); }
    if (!state.seenSet) state.seenSet = new Set();
    var out = [];
    items.forEach(function (it) {
      var k = (it && it.page) || '';
      if (k) {
        if (state.seenSet.has(k)) return;
        state.seenSet.add(k);
      }
      out.push(it);
    });
    return out;
  }

  function fetchDiscover(topic, page, force) {
    var key = 'discover:' + topic;
    function viaHelper() {
      return api('/api/discover?topic=' + encodeURIComponent(topic) + '&page=' + page + (force ? '&refresh=1' : ''))
        .then(function (data) {
          return { results: dedupeForPage(key, data.results || [], page), page: data.page || page, hasMore: !!data.hasMore };
        });
    }
    if (force) return viaHelper();
    return directDiscover(topic, page).then(function (d) {
      var results = dedupeForPage(key, d.results, page);
      if (results.length) return { results: results, page: page, hasMore: d.hasMore };
      log('direct discover empty, falling back to helper', topic, page);
      return viaHelper();
    });
  }

  function fetchSearch(query, page) {
    var key = 'search:' + String(query).toLowerCase();
    return directSearch(query, page).then(function (d) {
      var results = dedupeForPage(key, d.results, page);
      if (results.length) return { results: results, page: page, hasMore: d.hasMore };
      log('direct search empty, falling back to helper', query, page);
      return api('/api/search', { method: 'POST', body: JSON.stringify({ q: query, source: 'all', page: page }) })
        .then(function (data) {
          return { results: dedupeForPage(key, data.results || [], page), page: data.page || page, hasMore: !!data.hasMore };
        });
    });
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
      'body.wf-free-mode .browseWallpaperFooter,',
      'body.wf-free-mode .browseWallpaperFilter,',
      'body.wf-free-mode .browseWallpaperSearchContainer .filterBtn',
      '{display:none!important}',

      /* Installed-style shell: grid + pagination left, preview right, shelf bottom */
      '#wf-free-layout{flex:1 1 auto;width:100%;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 300px;grid-template-rows:minmax(0,1fr) auto;gap:10px}',
      '#wf-free-left{display:flex;flex-direction:column;min-width:0;min-height:0}',
      '#wf-free-grid{flex:1 1 auto;min-height:0;overflow-y:auto;display:grid!important;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:8px;align-content:start;align-items:start;padding:1px}',
      '#wf-free-pagination{flex:0 0 auto;display:flex;justify-content:center;align-items:center;gap:4px;padding:8px 0}',
      '#wf-free-pagination .wf-page-btn{min-width:28px;height:28px;padding:0 8px;border:1px solid #33566b;background:#0a141b;color:#cfe3ee;font-size:12px;line-height:1;cursor:pointer;border-radius:0}',
      '#wf-free-pagination .wf-page-btn:hover:not(:disabled){border-color:#6ea0b9;color:#fff}',
      '#wf-free-pagination .wf-page-btn.is-on{background:#4f88a5;border-color:#6ea0b9;color:#fff}',
      '#wf-free-pagination .wf-page-btn:disabled{opacity:.45;cursor:default}',
      '#wf-free-pagination .wf-page-btn:focus-visible{outline:2px solid #8fc7df;outline-offset:1px}',
      '#wf-free-pagination .wf-page-ellipsis{color:rgba(232,241,246,.5);font-size:12px;padding:0 2px}',
      '#wf-preview-panel{grid-column:2;grid-row:1;min-height:0;overflow-y:auto;background:#101c26;border:1px solid #33566b;padding:14px}',
      '#wf-installed-strip{grid-column:1 / span 2;grid-row:2;min-height:86px;border-top:1px solid #33566b;padding:8px 0;overflow-x:auto}',
      'body.wf-free-mode .browseWallpaperGridView{overflow:hidden!important}',
      'body.wf-free-mode #wf-free-grid > .wf-card{min-width:0;max-width:none;margin:0}',
      '#wf-free-grid > .wf-card{aspect-ratio:16/9;cursor:pointer}',
      '#wf-free-grid > .wf-card.wf-noimg{background-color:#162a3a}',
      '#wf-free-grid > .wf-card .wf-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '#wf-free-grid > .wf-card:focus-visible{outline:2px solid #6ea0b9;outline-offset:-2px}',
      '#wf-free-grid > .wf-card.wf-busy{opacity:.7;pointer-events:none}',
      '#wf-free-grid > .wf-card.wf-busy .wallpaperInfo{display:initial}',
      '#wf-free-grid > .wf-card.wf-saved .caption{background:rgba(0,0,0,.5)}',
      '#wf-free-grid > .wf-card .wf-placeholder{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);font-size:28px;color:rgba(255,255,255,.25)}',
      '#wf-free-grid > .wf-card .wf-quick{position:absolute;right:6px;top:6px;z-index:6;height:24px;padding:0 9px;border:1px solid rgba(110,160,185,.8);background:rgba(5,15,22,.86);color:#e8f7ff;font-size:10px;font-weight:650;letter-spacing:.03em;text-transform:uppercase;cursor:pointer;border-radius:2px}',
      '#wf-free-grid > .wf-card .wf-quick:hover{background:#4f88a5;color:#fff}',
      '#wf-free-grid > .wf-card .wf-quick:disabled{opacity:.65;cursor:wait}',
      '.wf-quick-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483001;padding:10px 16px;background:rgba(10,25,35,.96);border:1px solid #6ea0b9;color:#e8f7ff;font-size:12.5px;border-radius:4px;box-shadow:0 12px 30px rgba(0,0,0,.5)}',
      '.wf-quick-toast.error{border-color:#d46a6a;color:#ffd9d9}',
      '.wf-quick-toast[hidden]{display:none}',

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

      /* native-styled persistent preview panel */
      '#wf-preview-panel [hidden]{display:none!important}',
      '#wf-preview-panel .wf-panel{position:relative;display:flex;flex-direction:column;gap:10px;min-height:100%}',
      '#wf-preview-panel .wf-panel-title-row{display:flex;align-items:flex-start;gap:8px}',
      '#wf-preview-panel .wf-panel-title-row h2{flex:1 1 auto;min-width:0}',
      '#wf-preview-panel .wf-panel-close{flex:0 0 auto;width:26px;height:26px;padding:0;display:inline-flex;align-items:center;justify-content:center;background:#223c4b;border:1px solid #4f88a5;color:#dceef7;font-size:16px;line-height:1;border-radius:0;cursor:pointer}',
      '#wf-preview-panel .wf-panel-close:hover{background:#4f88a5;color:#fff}',
      '#wf-preview-panel .wf-panel-empty{flex:1 1 auto;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;min-height:240px;color:rgba(232,241,246,.45);font-size:13px;text-align:center}',
      '#wf-preview-panel .wf-panel-empty-icon{font-size:42px;color:rgba(255,255,255,.16)}',
      '#wf-preview-panel .wf-panel-media{position:relative;flex:0 0 auto;width:100%;aspect-ratio:16/9;background-color:#010203;background-position:center;background-size:cover;background-repeat:no-repeat;border:1px solid #223c4b;overflow:hidden}',
      '#wf-preview-panel .wf-panel-media::before{content:"";position:absolute;top:0;right:0;bottom:0;left:0;background:rgba(1,2,3,.45);z-index:1;pointer-events:none}',
      '#wf-preview-panel .wf-poster{position:absolute;top:0;left:0;width:100%;height:100%;object-fit:contain;background:transparent;z-index:2}',
      '#wf-preview-panel .wf-panel-fallback{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);font-size:36px;color:rgba(255,255,255,.18);z-index:2;display:none}',
      '#wf-preview-panel .wf-panel-media.wf-noimg .wf-panel-fallback{display:block}',
      '#wf-preview-panel .wf-badge{position:absolute;top:8px;left:8px;z-index:3;display:inline-flex;align-items:center;height:22px;padding:0 8px;background:rgba(1,2,3,.72);border:1px solid rgba(110,160,185,.75);color:#cfe6f1;font-size:11px;letter-spacing:.03em;text-transform:uppercase}',
      '#wf-preview-panel .wf-type{left:auto;right:8px}',
      '#wf-preview-panel h2{margin:0;font-size:18px;font-weight:600;line-height:1.3;color:#fff;overflow-wrap:anywhere}',
      '#wf-preview-panel .wf-meta{display:flex;gap:8px;flex-wrap:wrap;align-items:center;font-size:12px;color:rgba(232,241,246,.62)}',
      '#wf-preview-panel .wf-field{display:flex;flex-direction:column;gap:6px;font-size:12px;color:rgba(232,241,246,.7)}',
      '#wf-preview-panel .wf-quality{display:flex;flex-wrap:wrap;gap:6px}',
      '#wf-preview-panel .wf-q{height:28px;padding:0 12px;border:1px solid #33566b;background:#0a141b;color:#cfe3ee;font-size:12px;border-radius:0;cursor:pointer}',
      '#wf-preview-panel .wf-q:hover{border-color:#6ea0b9;color:#fff}',
      '#wf-preview-panel .wf-q.is-on{background:#4f88a5;border-color:#6ea0b9;color:#fff}',
      '#wf-preview-panel .wf-q:focus-visible{outline:2px solid #8fc7df;outline-offset:2px}',
      '#wf-preview-panel .wf-line{min-height:18px;font-size:12px;line-height:1.5;color:rgba(232,241,246,.66)}',
      '#wf-preview-panel .wf-line.ok{color:#bfe3c8}',
      '#wf-preview-panel .wf-line.error{color:#f0b8b8}',
      '#wf-preview-panel .wf-actions{display:flex;gap:8px;margin-top:auto}',
      '#wf-preview-panel .wf-actions .btn{height:36px;border-radius:0;display:inline-flex;align-items:center;justify-content:center;gap:7px;font-size:13px;flex:1 1 0;min-width:0}',
      '#wf-preview-panel .wf-install{background:#4f88a5;border:1px solid #6ea0b9;color:#fff}',
      '#wf-preview-panel .wf-install:hover{background:#6ea0b9;color:#fff}',
      '#wf-preview-panel .wf-use{background:#223c4b;border:1px solid #4f88a5;color:#dceef7}',
      '#wf-preview-panel .wf-use:hover:not(:disabled){background:#2f566a;color:#fff}',
      '#wf-preview-panel .btn:disabled{opacity:.45;cursor:default}',
      '#wf-preview-panel .wf-source-link{align-self:flex-start;font-size:12px;color:#8fc3da;text-decoration:none}',
      '#wf-preview-panel .wf-source-link:hover{text-decoration:underline;color:#c8e8f6}',
      '#wf-free-grid > .wf-card.wf-selected .selectBorder{border:2px solid #6ea0b9}',

      /* installed free wallpaper shelf */
      '#wf-installed-strip{overflow-y:hidden}',
      '#wf-installed-strip .wf-shelf-head{margin:0 0 6px;font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:rgba(232,241,246,.55)}',
      '#wf-installed-strip .wf-shelf-row{display:flex;align-items:stretch;gap:8px;min-height:64px}',
      '#wf-installed-strip .wf-shelf-tile{position:relative;flex:0 0 104px;width:104px;height:64px;padding:0;border:1px solid #33566b;background:#0a141b;color:#dceef7;overflow:hidden;cursor:pointer;text-align:left}',
      '#wf-installed-strip .wf-shelf-tile:hover{border-color:#6ea0b9}',
      '#wf-installed-strip .wf-shelf-tile.wf-shelf-selected{border-color:#6ea0b9;box-shadow:inset 0 0 0 1px #6ea0b9}',
      '#wf-installed-strip .wf-shelf-tile:focus-visible{outline:2px solid #8fc7df;outline-offset:-2px}',
      '#wf-installed-strip .wf-shelf-thumb{position:absolute;top:0;right:0;bottom:0;left:0;background-position:center;background-size:cover;background-repeat:no-repeat}',
      '#wf-installed-strip .wf-shelf-tile.wf-noimg .wf-shelf-thumb{display:none}',
      '#wf-installed-strip .wf-shelf-fallback{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);font-size:20px;color:rgba(255,255,255,.2)}',
      '#wf-installed-strip .wf-shelf-shade{position:absolute;top:0;right:0;bottom:0;left:0;background:linear-gradient(to top,rgba(1,2,3,.88),rgba(1,2,3,.08) 62%)}',
      '#wf-installed-strip .wf-shelf-name{position:absolute;left:6px;right:6px;bottom:5px;z-index:2;font-size:10px;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#e8f1f6;text-shadow:0 1px 2px rgba(0,0,0,.8)}',
      '#wf-installed-strip .wf-shelf-type{position:absolute;top:4px;left:4px;z-index:2;display:inline-flex;align-items:center;height:16px;padding:0 5px;background:rgba(1,2,3,.72);border:1px solid rgba(110,160,185,.7);color:#cfe6f1;font-size:9px;letter-spacing:.03em;text-transform:uppercase}',
      '#wf-installed-strip .wf-shelf-use{position:absolute;top:4px;right:4px;z-index:3;height:20px;padding:0 6px;border:1px solid rgba(110,160,185,.8);background:rgba(5,15,22,.86);color:#e8f7ff;font-size:9px;font-weight:650;letter-spacing:.03em;text-transform:uppercase;border-radius:0;cursor:pointer}',
      '#wf-installed-strip .wf-shelf-use:hover{background:#4f88a5;color:#fff}',
      '#wf-installed-strip .wf-shelf-use:disabled{opacity:.6;cursor:wait}',
      '#wf-installed-strip .wf-shelf-empty{padding:10px 2px;font-size:12px;color:rgba(232,241,246,.55)}',

      /* make Discover look like the selected native source tab */
      'body.wf-free-mode .browserSourceButton.sourceOverrideActive:not(.wf-discover-tab){background:#101c26!important;color:inherit!important;border-color:#6ea0b9!important;top:2px!important;padding:2px 4px 0!important;bottom:auto!important}',
      'body.wf-free-mode .browserSourceButton.wf-discover-tab{background:#6ea0b9!important;color:#fff!important;border-color:#6ea0b9!important;top:0!important;padding:2px 4px!important;bottom:1px!important}',

      /* keep the native toolbar and grid inside the real window even when
         Wallpaper Engine's page layout is wider than the visible viewport */
      'body.wf-free-mode .browseWallpaperSourceContainer,body.wf-free-mode .browseWallpaperSearchContainer{width:calc(100vw - 36px)!important;max-width:calc(100vw - 36px)!important;box-sizing:border-box!important}',
      'body.wf-free-mode .browseWallpaperBrowseContainerLeft,body.wf-free-mode .browseWallpaperBrowseContainerLeftTop,body.wf-free-mode .browseWallpaperGridParent,body.wf-free-mode .browseWallpaperGridAndNavigationView,body.wf-free-mode .browseWallpaperGridView{max-width:calc(100vw - 36px)!important;min-width:0!important}',
      'body.wf-free-mode .browseWallpaperBrowseContainerLeft{overflow:hidden!important}',

      /* Keep the native Mobile / Displays / Settings row, but size source
         tabs by their labels like the native Installed page. */
      'body.wf-free-mode .browseWallpaperSourceContainer .sourceBox{display:flex!important;justify-content:flex-start!important;width:100%!important;max-width:100%!important}',
      'body.wf-free-mode .browseWallpaperSourceContainer .sourceBox>.browserSourceGroupButton,body.wf-free-mode .browseWallpaperSourceContainer .sourceBox>.browserSourceButton,body.wf-free-mode .browseWallpaperSourceContainer .browserSourceGroupButton>.browserSourceButton{flex:0 0 auto!important;width:auto!important;min-width:0!important}',
      'body.wf-free-mode .browseWallpaperSourceContainer .browserSourceButton{padding-left:10px!important;padding-right:10px!important}',

      /* compact search/sort controls for narrow windows */
      '@media (max-width:1100px){',
      'body.wf-free-mode .browseWallpaperSourceContainer,body.wf-free-mode .browseWallpaperSearchContainer{max-width:100%!important;overflow:hidden!important}',
      'body.wf-free-mode .browseWallpaperSearchContainerSearchField{width:180px!important;flex:0 0 180px!important}',
      'body.wf-free-mode .browseWallpaperSearchContainerSort>droplist{width:140px!important}',
      'body.wf-free-mode .browseWallpaperSearchContainerSort>droplist .dropdown-toggle{overflow:hidden;text-overflow:ellipsis}',
      'body.wf-free-mode .browseWallpaperBrowseContainerLeft,body.wf-free-mode .browseWallpaperBrowseContainerLeftTop,body.wf-free-mode .browseWallpaperGridParent,body.wf-free-mode .browseWallpaperGridAndNavigationView,body.wf-free-mode .browseWallpaperGridView{min-width:0!important;max-width:100%!important;overflow:hidden!important}',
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

  function ensureLayout() {
    var view = q('.browseWallpaperGridView');
    if (!view) return null;
    var existing = document.getElementById('wf-free-layout');
    var existingGrid = document.getElementById('wf-free-grid');
    if (!existing || !document.documentElement.contains(existing) || !existingGrid ||
        !document.getElementById('wf-free-pagination') ||
        !document.getElementById('wf-preview-panel') ||
        !document.getElementById('wf-installed-strip')) {
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
      layoutEl = make('div');
      layoutEl.id = 'wf-free-layout';
      var left = make('div');
      left.id = 'wf-free-left';
      grid = make('div');
      grid.id = 'wf-free-grid';
      var pagination = make('div');
      pagination.id = 'wf-free-pagination';
      var panel = make('aside');
      panel.id = 'wf-preview-panel';
      var strip = make('div');
      strip.id = 'wf-installed-strip';
      left.appendChild(grid);
      left.appendChild(pagination);
      layoutEl.appendChild(left);
      layoutEl.appendChild(panel);
      layoutEl.appendChild(strip);
      view.appendChild(layoutEl);
    }
    else {
      layoutEl = existing;
      grid = existingGrid;
    }
    copyHostClasses();
    return grid;
  }

  function ensureGrid() {
    return ensureLayout();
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
    return Object.keys(state.saved).length > 0 || Object.keys(state.installed).length > 0;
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
    selectFirstIfNone();
  }

  function ensureSaveIcon(icons) {
    if (!icons || q('.statusIconInstalled', icons)) return;
    icons.appendChild(make('span', 'fas fa-save statusIconInstalled wallpaperStatusIcon galleryTooltipInstalled'));
  }

  function makeCard(item) {
    var key = itemKey(item);
    var saved = isInstalled(item);
    var card = make('div', 'browseWallpaperImage installed wf-card' + (saved ? ' wf-saved' : ''));
    card.setAttribute('role', 'button');
    card.setAttribute('tabindex', '0');
    card.setAttribute('data-source', item.source);
    card.setAttribute('aria-label', item.title + ' - free wallpaper from ' + (SOURCE_LABEL[item.source] || item.source));
    card.title = item.title + '  |  ' + (SOURCE_LABEL[item.source] || item.source) + '  |  click to preview';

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
    card.appendChild(quickButton(item, card));

    card.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      openPreview(item, card);
    });
    card.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        ev.stopPropagation();
        openPreview(item, card);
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

    if (state.drawer) {
      var idx = items.indexOf(state.drawer.item);
      if (idx >= 0) {
        var card = qa('.wf-card', grid)[idx];
        if (card) {
          card.classList.add('wf-selected');
          state.drawer.card = card;
        }
      }
      else {
        closePreview();
      }
    }

    renderPagination();
  }

  // ---------------------------------------------------------------- data

  function loadDiscoverPage(topic, page, force) {
    topic = topic || 'trending';
    page = Math.max(1, parseInt(page, 10) || 1);
    state.mode = topic === 'trending' ? 'trending' : 'topic';
    state.topic = topic;
    state.searchQuery = '';
    state.query = '';
    state.page = page;

    var request = ++state.req;
    state.loading = true;
    setStatus(page > 1 ? 'Loading page ' + page + '...' : 'Loading free wallpapers...');

    return fetchDiscover(topic, page, force)
      .then(function (data) {
        if (request !== state.req || !state.active) return;
        var items = (data.results || []).map(normalize);
        if (topic === 'trending' && page === 1) state.trending = items.slice();
        state.items = items;
        state.page = data.page || page;
        state.hasMore = !!data.hasMore;
        state.loading = false;
        render();
        if (grid) grid.scrollTop = 0;
        renderPagination();
        selectFirstIfNone();
        log(topic + ' page ' + state.page + ' loaded', items.length);
      })
      .catch(function (err) {
        if (request !== state.req || !state.active) return;
        state.loading = false;
        setStatus('The free wallpaper service is offline. Run setup.cmd once, then retry.', 'error', function () {
          loadDiscoverPage(topic, page, true);
        });
        renderPagination();
        log('discover page failed', err.message);
      });
  }

  function loadTrending(force) {
    // Page 1 can be served instantly from the cached first page; later
    // pages always fetch fresh (directly, or via the helper fallback).
    if (!force && state.page === 1 && state.trending.length && state.mode === 'trending') {
      state.items = state.trending.slice();
      state.hasMore = state.trending.length >= 20;
      render();
      if (grid) grid.scrollTop = 0;
      renderPagination();
      selectFirstIfNone();
      return Promise.resolve();
    }
    return loadDiscoverPage('trending', state.page, force);
  }

  function loadSearchPage(query, page) {
    query = String(query == null ? '' : query).trim();
    page = Math.max(1, parseInt(page, 10) || 1);
    state.mode = 'search';
    state.searchQuery = query;
    state.query = query;
    state.page = page;

    var request = ++state.req;
    state.loading = true;
    setStatus(page > 1 ? 'Loading page ' + page + ' of "' + query + '"...' : 'Searching motionbgs + DesktopHut...');

    return fetchSearch(query, page)
      .then(function (data) {
        if (request !== state.req || !state.active) return;
        var items = (data.results || []).map(normalize);
        state.items = items;
        state.page = data.page || page;
        state.hasMore = !!data.hasMore;
        state.loading = false;
        render();
        if (grid) grid.scrollTop = 0;
        renderPagination();
        selectFirstIfNone();
        log('search page ' + state.page + ' loaded', query, items.length);
      })
      .catch(function (err) {
        if (request !== state.req || !state.active) return;
        state.loading = false;
        setStatus('Search failed: ' + err.message, 'error', function () { loadSearchPage(query, page); });
        renderPagination();
        log('search failed', err.message);
      });
  }

  function goToPage(page) {
    page = parseInt(page, 10);
    if (!page || page < 1 || page === state.page || state.loading) return;
    if (state.mode === 'search') loadSearchPage(state.searchQuery, page);
    else loadDiscoverPage(state.topic || 'trending', page, false);
  }

  function renderPagination() {
    var host = document.getElementById('wf-free-pagination');
    if (!host) return;
    host.innerHTML = '';
    if (!state.active) return;

    function pageButton(label, page, opts) {
      opts = opts || {};
      var btn = make('button', 'wf-page-btn' + (opts.current ? ' is-on' : ''), label);
      btn.type = 'button';
      if (opts.label) btn.setAttribute('aria-label', opts.label);
      if (opts.current) btn.setAttribute('aria-current', 'page');
      btn.disabled = !!opts.disabled;
      if (!opts.disabled && !opts.current) {
        btn.addEventListener('click', function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          goToPage(page);
        });
      }
      host.appendChild(btn);
      return btn;
    }

    pageButton('«', state.page - 1, { label: 'Previous page', disabled: state.page <= 1 || state.loading });

    var start = Math.max(1, state.page - 2);
    var end = state.page + 2;
    if (!state.hasMore) end = Math.min(end, state.page);
    if (start > 1) {
      pageButton('1', 1, {});
      if (start > 2) host.appendChild(make('span', 'wf-page-ellipsis', '…'));
    }
    for (var n = start; n <= end; n++) {
      pageButton(String(n), n, { current: n === state.page });
    }

    pageButton('»', state.page + 1, { label: 'Next page', disabled: !state.hasMore || state.loading });
  }

  function runSearch(value) {
    if (!state.active) return;
    var query = String(value == null ? '' : value).trim();
    state.query = query;

    if (!query) {
      var request = ++state.req;
      state.mode = 'trending';
      state.topic = 'trending';
      state.searchQuery = '';
      state.page = 1;
      if (state.trending.length) {
        state.items = state.trending.slice();
        state.hasMore = state.trending.length >= 20;
        state.loading = false;
        render();
        if (grid) grid.scrollTop = 0;
        renderPagination();
        selectFirstIfNone();
      }
      else {
        loadDiscoverPage('trending', 1, false);
      }
      return;
    }

    loadSearchPage(query, 1);
  }

  // ---------------------------------------------------------------- preview drawer

  var panelEl = null;
  var ui = {};

  function ensurePreviewPanel() {
    var host = document.getElementById('wf-preview-panel');
    if (!host) return null;
    if (panelEl && host.contains(panelEl)) return panelEl;

    host.innerHTML = '';
    panelEl = make('div', 'wf-panel');

    var empty = make('div', 'wf-panel-empty');
    empty.appendChild(make('span', 'fas fa-image wf-panel-empty-icon'));
    empty.appendChild(make('div', '', 'Select a wallpaper to preview'));

    var media = make('div', 'wf-panel-media');
    var poster = make('img', 'wf-poster');
    poster.alt = '';
    var fallback = make('span', 'fas fa-image wf-panel-fallback');
    var sourceBadge = make('span', 'wf-badge wf-source');
    var typeBadge = make('span', 'wf-badge wf-type');
    media.appendChild(poster);
    media.appendChild(fallback);
    media.appendChild(sourceBadge);
    media.appendChild(typeBadge);

    var title = make('h2');
    title.id = 'wf-panel-title';
    var titleRow = make('div', 'wf-panel-title-row');
    var closeBtn = make('button', 'wf-panel-close', '\u00d7');
    closeBtn.type = 'button';
    closeBtn.title = 'Close preview';
    closeBtn.setAttribute('aria-label', 'Close preview');
    closeBtn.addEventListener('click', closePreview);
    titleRow.appendChild(title);
    titleRow.appendChild(closeBtn);
    var meta = make('div', 'wf-meta');
    var field = make('div', 'wf-field');
    field.appendChild(make('span', '', 'Quality'));
    var quality = make('div', 'wf-quality');
    field.appendChild(quality);
    var line = make('div', 'wf-line');
    line.setAttribute('role', 'status');
    var actions = make('div', 'wf-actions');
    var installBtn = make('button', 'btn btn-primary wf-install', 'Install');
    installBtn.type = 'button';
    var useBtn = make('button', 'btn wf-use', 'Use wallpaper');
    useBtn.type = 'button';
    useBtn.disabled = true;
    actions.appendChild(installBtn);
    actions.appendChild(useBtn);
    var sourceLink = make('a', 'wf-source-link', 'View source page');
    sourceLink.target = '_blank';
    sourceLink.rel = 'noopener';

    panelEl.appendChild(empty);
    panelEl.appendChild(media);
    panelEl.appendChild(titleRow);
    panelEl.appendChild(meta);
    panelEl.appendChild(field);
    panelEl.appendChild(line);
    panelEl.appendChild(actions);
    panelEl.appendChild(sourceLink);
    host.appendChild(panelEl);

    installBtn.addEventListener('click', installCurrent);
    useBtn.addEventListener('click', useCurrent);

    ui = {
      panel: panelEl,
      empty: empty,
      media: media,
      poster: poster,
      sourceBadge: sourceBadge,
      typeBadge: typeBadge,
      title: title,
      closeBtn: closeBtn,
      meta: meta,
      field: field,
      quality: quality,
      line: line,
      actions: actions,
      installBtn: installBtn,
      useBtn: useBtn,
      sourceLink: sourceLink
    };
    showPanelEmpty();
    return panelEl;
  }

  function showPanelEmpty() {
    if (!ui.panel) return;
    ui.empty.hidden = false;
    ui.media.hidden = true;
    ui.title.hidden = true;
    ui.closeBtn.hidden = true;
    ui.meta.hidden = true;
    ui.field.hidden = true;
    ui.line.hidden = true;
    ui.actions.hidden = true;
    ui.sourceLink.hidden = true;
    ui.poster.removeAttribute('src');
    ui.media.style.backgroundImage = '';
    ui.media.classList.add('wf-noimg');
    ui.quality.innerHTML = '';
    ui.line.textContent = '';
    ui.line.className = 'wf-line';
  }

  function showPanelDetails() {
    if (!ui.panel) return;
    ui.empty.hidden = true;
    ui.media.hidden = false;
    ui.title.hidden = false;
    ui.closeBtn.hidden = false;
    ui.meta.hidden = false;
    ui.line.hidden = false;
    ui.actions.hidden = false;
    ui.sourceLink.hidden = false;
  }

  function defaultQualities(source) {
    if (source === 'desktophut') return [{ value: 'scene', label: 'Scene 4K' }];
    return [{ value: '2160p', label: '4K' }, { value: '1080p', label: 'HD' }];
  }

  function fillQualities(list) {
    var d = state.drawer;
    if (!d || !ui.quality) return;
    var options = list && list.length ? list : defaultQualities(d.item.source);
    var has = false;
    for (var i = 0; i < options.length; i++) {
      if (String(options[i].value) === d.quality) has = true;
    }
    if (!has && options.length) d.quality = String(options[0].value);
    ui.quality.innerHTML = '';
    options.forEach(function (q) {
      var value = String(q.value);
      var btn = make('button', 'wf-q' + (value === d.quality ? ' is-on' : ''), String(q.label || q.value));
      btn.type = 'button';
      btn.setAttribute('aria-pressed', value === d.quality ? 'true' : 'false');
      btn.addEventListener('click', function () {
        d.quality = value;
        var all = ui.quality.querySelectorAll('.wf-q');
        for (var j = 0; j < all.length; j++) {
          all[j].classList.toggle('is-on', all[j] === btn);
          all[j].setAttribute('aria-pressed', all[j] === btn ? 'true' : 'false');
        }
        if (ui.line) { ui.line.textContent = ''; ui.line.className = 'wf-line'; }
      });
      ui.quality.appendChild(btn);
    });
    ui.field.hidden = !options.length;
  }

  function syncOpenPreviewInstalled() {
    if (!state.drawer) return;
    var entry = state.installed[state.drawer.item.page];
    state.drawer.installedPath = entry && entry.path ? entry.path : '';
    state.drawer.installedType = entry && entry.type ? entry.type : '';
    if (ui.installBtn) ui.installBtn.textContent = state.drawer.installedPath ? 'Reinstall' : 'Install';
    if (ui.useBtn) ui.useBtn.disabled = !state.drawer.installedPath;
  }

  function openPreview(item, card) {
    if (!ensurePreviewPanel()) return;
    var existing = state.installed[item.page] || null;
    var d = {
      item: item,
      card: card || null,
      kind: item.source === 'desktophut' ? 'scene' : 'video',
      preview: '',
      quality: item.source === 'desktophut' ? 'scene' : '2160p',
      installedPath: existing && existing.path ? existing.path : '',
      installedType: existing && existing.type ? existing.type : '',
      busy: false,
      applied: false,
      req: 0
    };
    state.drawer = d;

    var selected = qa('#wf-free-grid .wf-card.wf-selected');
    for (var i = 0; i < selected.length; i++) selected[i].classList.remove('wf-selected');
    if (d.card) d.card.classList.add('wf-selected');
    var shelfTiles = qa('#wf-installed-strip .wf-shelf-tile');
    for (var j = 0; j < shelfTiles.length; j++) {
      shelfTiles[j].classList.toggle('wf-shelf-selected', shelfTiles[j].getAttribute('data-page') === item.page);
    }

    showPanelDetails();
    ui.title.textContent = item.title;
    ui.meta.textContent = SOURCE_LABEL[item.source] || item.source;
    ui.sourceBadge.textContent = SOURCE_LABEL[item.source] || item.source;
    ui.typeBadge.textContent = d.kind === 'scene' ? 'Scene' : 'Video';
    ui.line.textContent = '';
    ui.line.className = 'wf-line';
    ui.installBtn.disabled = false;
    ui.installBtn.textContent = d.installedPath ? 'Reinstall' : 'Install';
    ui.useBtn.disabled = !d.installedPath;
    ui.useBtn.textContent = 'Use wallpaper';
    ui.poster.src = item.thumb ? thumbUrl(item.thumb) : '';
    ui.poster.alt = item.title;
    ui.media.style.backgroundImage = item.thumb ? 'url("' + thumbUrl(item.thumb).replace(/"/g, '%22') + '")' : '';
    ui.media.classList.toggle('wf-noimg', !item.thumb);
    ui.sourceLink.href = item.page || '#';
    ui.sourceLink.hidden = !item.page;
    fillQualities(defaultQualities(item.source));

    loadPreview(d);
  }

  function loadPreview(d) {
    var request = ++d.req;

    function applyPreview(data) {
      if (state.drawer !== d || request !== d.req) return;
      d.kind = data.kind || d.kind;
      ui.typeBadge.textContent = d.kind === 'scene' ? 'Scene' : 'Video';
      if (data.poster && !d.item.thumb) {
        ui.poster.src = data.poster;
        ui.media.classList.remove('wf-noimg');
      }
      fillQualities(data.qualities);
      if (data.preview) {
        d.preview = data.preview;
        // Wallpaper Engine's CEF renderer crashes on <video> playback
        // (STATUS_ILLEGAL_INSTRUCTION), so keep the poster preview and
        // send people to the source page for the animation.
      }
      if (data.warning) {
        ui.line.textContent = 'Preview metadata is incomplete, but installing still works.';
      }
    }

    function previewFailed(err) {
      if (state.drawer !== d || request !== d.req) return;
      fillQualities(defaultQualities(d.item.source));
      ui.line.textContent = 'Preview unavailable - you can still install it.';
      log('preview failed', err && err.message);
    }

    directPreview(d.item).then(applyPreview).catch(function (err) {
      log('direct preview failed, falling back to helper', err && err.message);
      api('/api/preview?source=' + encodeURIComponent(d.item.source) + '&page=' + encodeURIComponent(d.item.page))
        .then(applyPreview)
        .catch(previewFailed);
    });
  }

  function markCardSaved(card) {
    if (!card || !document.documentElement.contains(card)) return;
    card.classList.add('wf-saved');
    var icons = q('.icons', card);
    if (icons) {
      icons.classList.add('showGalleryTooltipInstalled');
      ensureSaveIcon(icons);
    }
  }

  function quickButton(item, card) {
    var entry = state.installed[item.page];
    var btn = make('button', 'wf-quick', entry && entry.path ? 'Use' : 'Install');
    btn.type = 'button';
    btn.title = entry && entry.path ? 'Apply this wallpaper' : 'Install to projects\\myprojects';
    btn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      if (btn.disabled) return;
      var saved = state.installed[item.page];
      if (saved && saved.path) quickUse(item, btn);
      else quickInstall(item, btn);
    });
    return btn;
  }

  function quickInstall(item, btn) {
    var key = itemKey(item);
    if (state.downloading[key]) return;
    state.downloading[key] = true;
    btn.disabled = true;
    btn.textContent = 'Installing';
    api('/api/download', {
      method: 'POST',
      body: JSON.stringify({
        source: item.source,
        page: item.page,
        title: item.title,
        thumb: item.thumb,
        quality: item.source === 'desktophut' ? 'scene' : '2160p'
      })
    }).then(function (res) {
      delete state.downloading[key];
      state.saved[key] = true;
      state.installed[item.page] = {
        page: item.page,
        source: item.source,
        title: item.title,
        thumb: item.thumb,
        path: res.path,
        folder: res.folder,
        type: res.type
      };
      renderShelf();
      markCardSaved(btn.closest('.wf-card'));
      btn.disabled = false;
      btn.textContent = 'Use';
      btn.title = 'Apply this wallpaper';
      showReloadButton(true);
      quickToast(item.title + (res.existing ? ' is already installed.' : ' installed.'));
      log('quick installed', res.name, res.mb, res.type);
    }).catch(function (err) {
      delete state.downloading[key];
      btn.disabled = false;
      btn.textContent = 'Retry';
      btn.title = err.message;
      quickToast(err.message, true);
      log('quick install failed', item.title, err.message);
    });
  }

  function quickUse(item, btn) {
    var entry = state.installed[item.page];
    if (!entry || !entry.path) {
      btn.textContent = 'Install';
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Applying';
    api('/api/use', {
      method: 'POST',
      body: JSON.stringify({ path: entry.path })
    }).then(function () {
      btn.disabled = false;
      btn.textContent = 'Applied';
      quickToast(item.title + ' is now your desktop wallpaper.');
      setTimeout(function () {
        if (btn.textContent === 'Applied') btn.textContent = 'Use';
      }, 2500);
    }).catch(function (err) {
      btn.disabled = false;
      btn.textContent = 'Use';
      quickToast(err.message, true);
      log('quick use failed', item.title, err.message);
    });
  }

  function quickToast(message, error) {
    var el = q('#wf-quick-toast');
    if (!el) {
      el = make('div', 'wf-quick-toast');
      el.id = 'wf-quick-toast';
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.className = 'wf-quick-toast' + (error ? ' error' : '');
    el.hidden = false;
    clearTimeout(quickToast.timer);
    quickToast.timer = setTimeout(function () { el.hidden = true; }, 4000);
  }

  function installCurrent() {
    var d = state.drawer;
    if (!d || d.busy) return;

    d.busy = true;
    var key = itemKey(d.item);
    state.downloading[key] = true;
    ui.installBtn.disabled = true;
    ui.useBtn.disabled = true;
    ui.installBtn.textContent = 'Installing...';
    ui.line.className = 'wf-line';
    ui.line.textContent = 'Downloading into projects\\myprojects...';

    api('/api/download', {
      method: 'POST',
      body: JSON.stringify({
        source: d.item.source,
        page: d.item.page,
        title: d.item.title,
        thumb: d.item.thumb,
        quality: d.quality
      })
    }).then(function (res) {
      delete state.downloading[key];
      state.saved[key] = true;
      d.busy = false;
      d.installedPath = res.path || '';
      d.installedType = res.type || d.kind;
      state.installed[d.item.page] = {
        page: d.item.page,
        source: d.item.source,
        title: d.item.title,
        thumb: d.item.thumb,
        path: res.path,
        folder: res.folder,
        type: d.installedType
      };
      renderShelf();
      markCardSaved(d.card);
      ui.installBtn.disabled = false;
      ui.installBtn.textContent = 'Reinstall';
      ui.useBtn.disabled = !d.installedPath;
      ui.line.className = 'wf-line ok';
      ui.line.textContent = (res.existing ? 'Already installed' : 'Installed') +
        ' - ' + (res.type === 'scene' ? 'scene' : 'video') +
        ' - ' + (res.mb != null ? res.mb + ' MB' : res.name || '');
      showReloadButton(true);
      log('installed', res.name, res.mb, res.type);
    }).catch(function (err) {
      delete state.downloading[key];
      d.busy = false;
      ui.installBtn.disabled = false;
      ui.installBtn.textContent = d.installedPath ? 'Reinstall' : 'Install';
      ui.useBtn.disabled = !d.installedPath;
      ui.line.className = 'wf-line error';
      ui.line.textContent = err.message;
      log('install failed', d.item.title, err.message);
    });
  }

  function useCurrent() {
    var d = state.drawer;
    if (!d || d.busy || !d.installedPath) return;

    d.busy = true;
    ui.installBtn.disabled = true;
    ui.useBtn.disabled = true;
    ui.useBtn.textContent = 'Applying...';
    ui.line.className = 'wf-line';
    ui.line.textContent = 'Asking Wallpaper Engine to apply it...';

    api('/api/use', {
      method: 'POST',
      body: JSON.stringify({ path: d.installedPath })
    }).then(function () {
      d.busy = false;
      d.applied = true;
      ui.installBtn.disabled = false;
      ui.useBtn.disabled = false;
      ui.useBtn.textContent = 'Applied';
      ui.line.className = 'wf-line ok';
      ui.line.textContent = 'Applied to your desktop.';
    }).catch(function (err) {
      d.busy = false;
      ui.installBtn.disabled = false;
      ui.useBtn.disabled = false;
      ui.useBtn.textContent = 'Use wallpaper';
      ui.line.className = 'wf-line error';
      ui.line.textContent = err.message;
      log('use failed', err.message);
    });
  }

  function closePreview() {
    var d = state.drawer;
    state.drawer = null;
    var selected = qa('#wf-free-grid .wf-card.wf-selected');
    for (var i = 0; i < selected.length; i++) selected[i].classList.remove('wf-selected');
    var shelfTiles = qa('#wf-installed-strip .wf-shelf-tile.wf-shelf-selected');
    for (var j = 0; j < shelfTiles.length; j++) shelfTiles[j].classList.remove('wf-shelf-selected');
    showPanelEmpty();
    if (d && d.card && document.documentElement.contains(d.card)) {
      try { d.card.focus(); } catch (e) { }
    }
  }

  function selectFirstIfNone() {
    if (state.drawer || !state.items.length) return;
    var items = sortedItems();
    if (!items.length) return;
    openPreview(items[0], q('.wf-card', grid));
  }

  // ---------------------------------------------------------------- library

  function normalizeTitle(value) {
    return String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function isInstalled(item) {
    if (!item) return false;
    if (state.installed[item.page]) return true;
    if (state.saved[itemKey(item)]) return true;
    var title = normalizeTitle(item.title);
    for (var i = 0; i < state.libraryFiles.length; i++) {
      var file = state.libraryFiles[i];
      if (file === title || file === title + '.mp4') return true;
    }
    return false;
  }

  function shelfItem(entry) {
    return {
      title: entry.title || 'Untitled wallpaper',
      source: entry.source || 'free',
      page: entry.page || '',
      thumb: entry.thumb || '',
      index: -1
    };
  }

  function renderShelf() {
    var strip = q('#wf-installed-strip');
    if (!strip) return;
    var entries = Object.keys(state.installed).map(function (key) { return state.installed[key]; });
    strip.innerHTML = '';
    strip.appendChild(make('div', 'wf-shelf-head', 'Installed free wallpapers (' + entries.length + ')'));
    if (!entries.length) {
      strip.appendChild(make('div', 'wf-shelf-empty', 'Nothing installed yet. Use Install on any card.'));
      return;
    }

    var row = make('div', 'wf-shelf-row');
    entries.forEach(function (entry) {
      var tile = make('div', 'wf-shelf-tile');
      tile.setAttribute('role', 'button');
      tile.setAttribute('tabindex', '0');
      tile.setAttribute('data-page', entry.page || '');
      tile.title = entry.title || 'Untitled wallpaper';
      if (state.drawer && state.drawer.item.page === entry.page) tile.classList.add('wf-shelf-selected');

      if (entry.thumb) {
        var thumb = make('div', 'wf-shelf-thumb');
        thumb.style.backgroundImage = 'url("' + thumbUrl(entry.thumb).replace(/"/g, '%22') + '")';
        tile.appendChild(thumb);
      }
      else {
        tile.classList.add('wf-noimg');
        tile.appendChild(make('span', 'fas fa-image wf-shelf-fallback'));
      }
      tile.appendChild(make('div', 'wf-shelf-shade'));
      tile.appendChild(make('div', 'wf-shelf-name', entry.title || 'Untitled wallpaper'));
      tile.appendChild(make('div', 'wf-shelf-type', entry.type === 'scene' ? 'Scene' : 'Video'));

      var useBtn = make('button', 'wf-shelf-use', 'Use');
      useBtn.type = 'button';
      useBtn.title = entry.path ? 'Apply this wallpaper' : 'Install it again to apply';
      if (!entry.path) useBtn.disabled = true;
      useBtn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
        if (useBtn.disabled) return;
        useBtn.disabled = true;
        useBtn.textContent = '...';
        api('/api/use', {
          method: 'POST',
          body: JSON.stringify({ path: entry.path })
        }).then(function () {
          useBtn.textContent = 'Applied';
          quickToast((entry.title || 'Wallpaper') + ' is now your desktop wallpaper.');
          setTimeout(function () {
            if (useBtn.textContent === 'Applied') {
              useBtn.disabled = false;
              useBtn.textContent = 'Use';
            }
          }, 2000);
        }).catch(function (err) {
          useBtn.disabled = false;
          useBtn.textContent = 'Use';
          quickToast(err.message, true);
          log('shelf use failed', entry.title, err.message);
        });
      });
      tile.appendChild(useBtn);

      function selectTile() {
        openPreview(shelfItem(entry), null);
      }
      tile.addEventListener('click', selectTile);
      tile.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          selectTile();
        }
      });

      row.appendChild(tile);
    });
    strip.appendChild(row);
  }

  function hydrateLibrary() {
    api('/api/library?t=' + Date.now()).then(function (data) {
      var map = {};
      (data.entries || []).forEach(function (entry) {
        if (entry && entry.page) map[entry.page] = entry;
      });
      state.installed = map;
      state.libraryFiles = (data.files || []).map(normalizeTitle);
      if (state.active) {
        syncOpenPreviewInstalled();
        render();
        renderShelf();
        showReloadButton(hasSaved());
      }
    }).catch(function (err) {
      log('library failed', err.message);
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

  function resetNativeLayout() {
    var els = qa('.browseWallpaperSourceContainer, .browseWallpaperSearchContainer, ' +
      '.browseWallpaperSourceContainer .controls, ' +
      '.browseWallpaperSourceContainer .browserSourceButton');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      el.style.removeProperty('width');
      el.style.removeProperty('max-width');
      el.style.removeProperty('min-width');
      el.style.removeProperty('flex');
      el.style.removeProperty('flex-shrink');
      if (!el.getAttribute('style')) el.removeAttribute('style');
    }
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
    state.enteredAt = Date.now();
    state.query = '';
    state.page = 1;
    state.mode = 'trending';
    state.topic = 'trending';
    state.searchQuery = '';
    state.hasMore = false;
    document.body.classList.add('wf-free-mode');
    markDiscoverTab(tab);

    grid = ensureGrid();
    if (grid) {
      if (layoutEl) layoutEl.style.display = '';
      grid.style.display = '';
      grid.scrollTop = 0;
      copyHostClasses();
    }
    renderShelf();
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
      state.hasMore = state.trending.length >= 20;
      render();
      renderPagination();
      selectFirstIfNone();
    }
    else {
      loadTrending(false);
    }

    hydrateLibrary();
    log('free discover opened');
  }

  function recentlyEntered() {
    return state.active && state.enteredAt && (Date.now() - state.enteredAt) < 2500;
  }

  function exitFreeMode() {
    if (!state.active) return;
    state.active = false;
    state.req++;
    document.body.classList.remove('wf-free-mode');
    if (discoverTab) discoverTab.classList.remove('wf-discover-tab');
    if (layoutEl) layoutEl.style.display = 'none';
    if (grid) grid.style.display = 'none';
    if (reloadWrap) reloadWrap.style.display = 'none';

    var input = q('#browseSearchFilterText');
    if (input) {
      setInputValue(input, '');
      if (state.placeholder != null) input.setAttribute('placeholder', state.placeholder);
    }
    state.query = '';
    clearTimeout(searchTimer);
    resetNativeLayout();
    closePreview();
    state.enteredAt = 0;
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
      if (state.active) {
        if (!event.isTrusted) {
          // The native UI programmatically clicks Installed while the browse
          // page initializes. Do not let that switch sources or leave free mode.
          event.preventDefault();
          event.stopPropagation();
          if (event.stopImmediatePropagation) event.stopImmediatePropagation();
          log('ignored programmatic source click');
          return;
        }
        exitFreeMode();
      }
      return;
    }

    if (state.active && !recentlyEntered() && target.closest('.browseWallpaperSourceContainer')) {
      // Only source-switching controls leave the free feed. The monitor row,
      // display picker, and empty header space must keep it open.
      if (target.closest('.browserSourceGroupButton') || target.closest('droplist')) exitFreeMode();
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

  }

  function onDocumentInput(event) {
    if (!state.active || state.ignoreInput) return;
    if (!event.target || event.target.id !== 'browseSearchFilterText') return;

    var value = event.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(function () { runSearch(value); }, 450);
  }

  function onDocumentKeyDown(event) {
    if (state.drawer && event.key === 'Escape') {
      event.preventDefault();
      if (event.stopImmediatePropagation) event.stopImmediatePropagation();
      closePreview();
      return;
    }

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
    if (state.active && !recentlyEntered() && location.hash.indexOf('browsewallpapers') === -1) exitFreeMode();
  }

  // ---------------------------------------------------------------- start

  function init() {
    ensureStyle();
    resetNativeLayout();
    if (window.__wfLayoutObserver) {
      try { window.__wfLayoutObserver.disconnect(); } catch (e) { }
      window.__wfLayoutObserver = null;
    }
    document.addEventListener('click', onDocumentClick, true);
    document.addEventListener('input', onDocumentInput, true);
    document.addEventListener('keydown', onDocumentKeyDown, true);
    window.addEventListener('hashchange', onHashChange);

    window.__wf = {
      enter: enterFreeMode,
      exit: exitFreeMode,
      search: runSearch,
      preview: openPreview,
      closePreview: closePreview,
      install: installCurrent,
      use: useCurrent,
      hydrate: hydrateLibrary,
      state: state,
      render: render
    };
    log('native Discover script ready');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
