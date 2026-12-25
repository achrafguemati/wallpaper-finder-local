(function () {
  'use strict';

  // Free Discover for Wallpaper Engine - native look, free API source.
  // Phase 1: browsing only (native grid, native detail preview, search,
  // native footer pagination). No local helper needed to browse.
  // Install/Use inside the native detail view arrive in Phase 2.

  var API = 'http://localhost:17890';
  var SOURCE_LABEL = {
    motionbgs: 'MOTIONBGS',
    desktophut: 'DESKTOPHUT',
    moewalls: 'MOEWALLS',
    wallpaperwaifu: 'WALLPAPERWAIFU'
  };

  var state = {
    active: false,
    items: [],
    trending: [],
    query: '',
    page: 1,
    hasMore: false,
    catalogTotal: 35875,
    mode: 'trending',
    topic: 'trending',
    searchQuery: '',
    seenKey: '',
    seenSet: null,
    loading: false,
    chunkLoading: false,
    chunkToken: 0,
    lastFillAt: 0,
    req: 0,
    drawer: null,
    installed: {},
    libraryEntries: [],
    sortLabel: '',
    sortDesc: false,
    placeholder: '',
    ignoreInput: false,
    legacyMode: false,
    searchFocused: false,
    webmAllowed: true,
    webmFailStreak: 0,
    webmFailed: {},
    videoUrl: '',
    lastAction: null,
    forcePending: false,
    prefetched: {},
    enteredAt: 0,
    exitedAt: 0,
    exitTimer: null
  };

  var CHUNK_SIZE = 100;
  var WEBM_STALL_MS = 6000;
  var LIBRARY_CACHE_KEY = 'wf.library.v6';
  var webmTimer = 0;

  var styleEl = null;
  var grid = null;
  var layoutEl = null;
  var discoverTab = null;
  var searchTimer = 0;
  var enterTries = 0;
  var hostObserver = null;
  var viewObserver = null;
  var playlistCoverObserver = null;
  var playlistCoverTimer = 0;
  var monitorCoverTimer = 0;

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

  function apiError(message, code) {
    var err = new Error(message);
    if (code) err.code = code;
    return err;
  }

  // Read-only GETs get one quiet retry; installs/applies never retry on their
  // own because a download might already have reached the helper.
  function api(path, opts) {
    opts = opts || {};
    var method = opts.method || 'GET';
    var requestUrl = API + path;
    // /api/search is a read-only POST, so it is safe to retry once as well.
    var readOnly = method === 'GET' || path.indexOf('/api/search') === 0;
    var maxAttempts = readOnly ? 2 : 1;
    return new Promise(function (resolve, reject) {
      function send(attempt) {
        var xhr = new XMLHttpRequest();
        var settled = false;
        function fail(err, retryable) {
          if (settled) return;
          settled = true;
          if (retryable && attempt + 1 < maxAttempts) {
            setTimeout(function () { send(attempt + 1); }, 1500);
            return;
          }
          reject(err);
        }
        xhr.open(method, requestUrl, true);
        if (method === 'POST') xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.onreadystatechange = function () {
          if (xhr.readyState !== 4 || settled) return;
          var data = {};
          try { data = xhr.responseText ? JSON.parse(xhr.responseText) : {}; } catch (e) { }
          if (xhr.status >= 200 && xhr.status < 300 && data.ok !== false) {
            settled = true;
            resolve(data);
            return;
          }
          if (xhr.status === 0) {
            fail(apiError('Helper offline', 'offline'), true);
            return;
          }
          fail(apiError(data.error || ('Request failed (' + xhr.status + ')'), 'http'), xhr.status >= 500);
        };
        xhr.onerror = function () { fail(apiError('Helper offline', 'offline'), true); };
        xhr.ontimeout = function () { fail(apiError('Helper offline', 'offline'), true); };
        xhr.send(opts.body || null);
      }
      send(0);
    });
  }

  var helperState = { at: 0, ok: false };
  function checkHelper(force) {
    var now = Date.now();
    var ttl = helperState.ok ? 15000 : 1200;
    if (!force && now - helperState.at < ttl) return Promise.resolve(helperState.ok);
    return new Promise(function (resolve) {
      var xhr = new XMLHttpRequest();
      var done = false;
      function finish(ok) {
        if (done) return;
        done = true;
        helperState = { at: Date.now(), ok: !!ok };
        resolve(!!ok);
      }
      xhr.open('GET', API + '/api/status', true);
      xhr.timeout = 3000;
      xhr.onreadystatechange = function () {
        if (xhr.readyState !== 4) return;
        var ok = false;
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            var data = JSON.parse(xhr.responseText || '{}');
            ok = data.ok !== false;
          } catch (e) { ok = true; }
        }
        finish(ok);
      };
      xhr.onerror = function () { finish(false); };
      xhr.ontimeout = function () { finish(false); };
      try { xhr.send(); } catch (e) { finish(false); }
    });
  }

  function waitForHelper(attempts, onWait) {
    return checkHelper(true).then(function (ok) {
      if (ok || attempts <= 1) return ok;
      if (onWait) onWait();
      return new Promise(function (resolve) { setTimeout(resolve, 550); }).then(function () {
        return waitForHelper(attempts - 1, null);
      });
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

  function appendItems(existing, incoming) {
    var seen = {};
    existing.forEach(function (item) { seen[itemKey(item)] = 1; });
    var added = 0;
    incoming.forEach(function (item) {
      var key = itemKey(item);
      if (seen[key]) return;
      seen[key] = 1;
      existing.push(item);
      added++;
    });
    return added;
  }

  var decodeEl = null;
  function decodeEntities(text) {
    if (!text || text.indexOf('&') < 0) return text;
    try {
      if (!decodeEl) decodeEl = document.createElement('textarea');
      decodeEl.innerHTML = text;
      return decodeEl.value;
    } catch (e) { return text; }
  }

  function normalize(item, index) {
    return {
      title: decodeEntities(String((item && item.title) || 'Untitled wallpaper').trim()),
      source: String((item && item.source) || 'free'),
      page: String((item && item.page) || ''),
      thumb: String((item && item.thumb) || ''),
      kind: String((item && item.kind) || 'video'),
      index: index
    };
  }

  function hasNewSource(sources) {
    if (!sources) return false;
    return sources.indexOf('moewalls') !== -1 || sources.indexOf('wallpaperwaifu') !== -1;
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
        return { kind: kind, preview: preview, poster: poster, qualities: hasZip ? [{ value: 'scene', label: 'Scene 4K' }] : [{ value: 'source', label: 'Original' }] };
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

  function rankSearchResults(query, items) {
    var phrase = String(query || '').toLowerCase().trim();
    if (!phrase) return items;
    var tokens = phrase.split(/\s+/).filter(function (t) { return !!t; });

    function score(title) {
      var t = String(title || '').toLowerCase();
      if (t.indexOf(phrase) !== -1) return 0;
      var all = true, any = false;
      tokens.forEach(function (tok) {
        if (t.indexOf(tok) !== -1) any = true;
        else all = false;
      });
      if (all) return 1;
      return any ? 2 : 3;
    }

    return items.map(function (item, i) {
      return { item: item, score: score(item.title), i: i };
    }).sort(function (a, b) {
      return a.score - b.score || a.i - b.i;
    }).map(function (entry) { return entry.item; });
  }

  function fetchDiscover(topic, page, force) {
    var key = 'discover:' + topic;

    function viaHelper() {
      return api('/api/discover?topic=' + encodeURIComponent(topic) + '&page=' + page + '&sources=all' + (force ? '&refresh=1' : ''))
        .then(function (data) {
          state.legacyMode = !hasNewSource(data.sources);
          return { results: dedupeForPage(key, data.results || [], page), page: data.page || page, hasMore: !!data.hasMore };
        });
    }

    function viaDirect() {
      state.legacyMode = true;
      return directDiscover(topic, page).then(function (d) {
        return { results: dedupeForPage(key, d.results, page), page: page, hasMore: d.hasMore };
      });
    }

    function normal() {
      return viaHelper().then(function (result) {
        if (result.results.length) return result;
        log('helper discover empty, falling back to direct', topic, page);
        return viaDirect();
      }).catch(function (err) {
        log('helper discover failed, falling back to direct', err.message);
        return viaDirect();
      });
    }

    var preKey = 'discover:' + topic + ':' + page;
    var pre = force ? null : state.prefetched[preKey];
    if (pre) {
      delete state.prefetched[preKey];
      return pre.then(function (data) {
        if (!data) return normal();
        state.legacyMode = !hasNewSource(data.sources);
        return { results: dedupeForPage(key, data.results || [], page), page: data.page || page, hasMore: !!data.hasMore };
      }).catch(function (err) {
        log('prefetch failed, fetching normally', err && err.message);
        return normal();
      });
    }

    return normal();
  }

  function prefetchDiscover(topic, page) {
    var preKey = 'discover:' + topic + ':' + page;
    if (state.prefetched[preKey]) return;
    if (Object.keys(state.prefetched).length > 8) state.prefetched = {};
    var p = api('/api/discover?topic=' + encodeURIComponent(topic) + '&page=' + page + '&sources=all')
      .then(function (data) {
        return { results: data.results || [], page: data.page || page, hasMore: !!data.hasMore, sources: data.sources };
      });
    p.catch(function () { delete state.prefetched[preKey]; });
    state.prefetched[preKey] = p;
  }

  function fetchSearch(query, page) {
    var key = 'search:' + String(query).toLowerCase();

    function viaHelper() {
      return api('/api/search', { method: 'POST', body: JSON.stringify({ q: query, sources: 'all', page: page }) })
        .then(function (data) {
          state.legacyMode = !hasNewSource(data.sources);
          return { results: dedupeForPage(key, data.results || [], page), page: data.page || page, hasMore: !!data.hasMore };
        });
    }

    function viaDirect() {
      state.legacyMode = true;
      return directSearch(query, page).then(function (d) {
        return { results: dedupeForPage(key, d.results, page), page: page, hasMore: d.hasMore };
      });
    }

    function normal() {
      return viaHelper().then(function (result) {
        if (result.results.length) return result;
        log('helper search empty, falling back to direct', query, page);
        return viaDirect();
      }).catch(function (err) {
        log('helper search failed, falling back to direct', err.message);
        return viaDirect();
      });
    }

    var preKey = 'search:' + String(query).toLowerCase() + ':' + page;
    var pre = state.prefetched[preKey];
    if (pre) {
      delete state.prefetched[preKey];
      return pre.then(function (data) {
        if (!data) return normal();
        state.legacyMode = !hasNewSource(data.sources);
        return { results: dedupeForPage(key, data.results || [], page), page: data.page || page, hasMore: !!data.hasMore };
      }).catch(function (err) {
        log('search prefetch failed, fetching normally', err && err.message);
        return normal();
      });
    }

    return normal();
  }

  function prefetchSearch(query, page) {
    var preKey = 'search:' + String(query).toLowerCase() + ':' + page;
    if (state.prefetched[preKey]) return;
    if (Object.keys(state.prefetched).length > 8) state.prefetched = {};
    var p = api('/api/search', { method: 'POST', body: JSON.stringify({ q: query, sources: 'all', page: page }) })
      .then(function (data) {
        return { results: data.results || [], page: data.page || page, hasMore: !!data.hasMore, sources: data.sources };
      });
    p.catch(function () { delete state.prefetched[preKey]; });
    state.prefetched[preKey] = p;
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
      'body.wf-free-mode .browseFolderNavigation,',
      'body.wf-free-mode .browseWallpaperFilter',
      '{display:none!important}',
      'body.wf-free-mode .filterBtn .browseFilterActiveClass{display:none!important}',
      'body.wf-free-mode .browseWallpaperSearchContainerSort{position:relative;z-index:1}',
      'body.wf-free-mode .browseWallpaperPagination.wf-has-our-pagination > *:not(#wf-free-pagination){display:none!important}',
      'body.wf-free-mode .browseWallpaperGridView .browseWallpaperImage:not(.wf-card){display:none!important}',
      'body.wf-free-mode .browseWallpaperGridView{padding-top:0!important}',
      'body.wf-free-mode .browseWallpaperSourceContainer{margin-top:0}',
      'body.wf-free-mode .browseWallpaperGridView{margin-top:-26px}',
      'body.wf-free-mode #wf-preview-panel{margin-top:-32px;height:calc(100% + 32px)}',
      'body.wf-free-mode .browseWallpaperPagination{position:relative!important;z-index:1;margin-top:6px!important}',

      /* generated Installed covers are 16:9: fill the native square card and
         the detail preview instead of letterboxing them. Native scene cards
         keep their own square artwork. */
      '.browseWallpaperImage[style*="/api/cover"]{background-size:cover!important;background-position:center!important;background-repeat:no-repeat!important}',
      '.browseWallpaperImage[style*="/api/cover"]:hover{background-size:auto 120%!important}',
      '.browseWallpaperDetailView .previewContainer>div{height:100%}',
      '.browseWallpaperDetailView .previewImage[src*="/api/cover"]{object-fit:cover!important;width:100%!important;height:100%!important;display:block}',

      /* native shell: our grid sits directly in the native grid view,
         pagination lives in the native footer, preview in the native
         detail view. No custom layout furniture. */
      '#wf-free-grid{display:none}',
      'body.wf-free-mode #wf-free-grid{width:100%;display:grid!important;grid-template-columns:repeat(auto-fill,minmax(148px,1fr));gap:4px;align-content:start;align-items:start;padding:25px 1px 1px}',
      '@media (min-width:1580px){body.wf-free-mode #wf-free-grid{grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:6px}}',
      '#wf-free-pagination{display:none;align-items:center;gap:4px}',
      'body.wf-free-mode #wf-free-pagination{display:inline-flex}',
      'body.wf-free-mode #wf-free-pagination.wf-pagination-fallback{display:flex!important;align-items:center;justify-content:center;gap:4px;flex:0 0 auto;height:30px;margin-top:6px}',
      '#wf-free-pagination .wf-page-btn{min-width:26px;height:26px;padding:0 5px;border:1px solid transparent;background:transparent;color:#9db8c6;font-size:14px;line-height:1;cursor:pointer;border-radius:0;transition:background-color .15s ease,color .15s ease}',
      '#wf-free-pagination .wf-page-btn:hover:not(:disabled){background:#223c4b;color:#fff}',
      '#wf-free-pagination .wf-page-btn.is-on{background:transparent;border-color:transparent;color:#fff;font-weight:600}',
      '#wf-free-pagination .wf-page-btn:disabled{opacity:.45;cursor:default}',
      '#wf-free-pagination .wf-page-btn:focus-visible{outline:2px solid #8fc7df;outline-offset:1px}',
      '#wf-free-pagination .wf-page-ellipsis{color:rgba(232,241,246,.5);font-size:12px;padding:0 2px}',
      '#wf-free-pagination .wf-loadmore{height:26px;padding:0 10px;border:0;background:transparent;color:#cfe3ee;font-size:13px;line-height:26px;cursor:pointer;border-radius:0}',
      '#wf-free-pagination .wf-loadmore:hover:not(:disabled){color:#fff;background:#223c4b}',
      '#wf-free-pagination .wf-loadmore:disabled{opacity:.45;cursor:default}',
      '#wf-free-pagination .wf-loadmore:focus-visible{outline:2px solid #8fc7df;outline-offset:1px}',
      '#wf-free-pagination .wf-loaddone{color:#cfe3ee;font-size:13px;padding:0 8px}',
      '#wf-free-pagination .wf-counter{color:rgba(232,241,246,.55);font-size:12px;padding:0 6px}',
      '#wf-free-pagination .wf-feed-state{color:rgba(232,241,246,.45);font-size:12px;padding:0 6px}',
      'body.wf-free-mode .browseWallpaperSearchContainerFill{display:flex;align-items:center;justify-content:center;min-width:0;overflow:hidden}',
      '#wf-categories{display:none}',
      'body.wf-free-mode #wf-categories{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:1px 10px;max-height:32px;overflow:hidden;padding:0 10px}',
      '#wf-categories .wf-cat{flex:0 0 auto;background:transparent;border:0;padding:0 0 2px;color:rgba(232,241,246,.5);font-size:11px;line-height:14px;letter-spacing:.6px;text-transform:uppercase;cursor:pointer;transition:color .15s ease}',
      '#wf-categories .wf-cat:hover{color:#fff}',
      '#wf-categories .wf-cat.is-on{color:#fff;box-shadow:inset 0 -2px 0 #6ea0b9}',
      '#wf-categories .wf-cat:focus-visible{outline:2px solid #8fc7df;outline-offset:1px}',
      '#wf-preview-panel{display:none;height:100%;overflow-y:auto;padding:14px 10px 14px 20px;box-sizing:border-box}',
      'body.wf-free-mode #wf-preview-panel{display:block}',
      'body.wf-free-mode .browseWallpaperDetailView.wf-has-panel > *:not(#wf-preview-panel){display:none!important}',
      '#wf-free-grid > .wf-card{min-width:0;max-width:none;margin:0}',
      '#wf-free-grid > .wf-card{aspect-ratio:1/1;cursor:pointer}',
      '#wf-free-grid > .wf-card{background-size:cover!important;background-position:center!important;background-repeat:no-repeat!important}',
      '#wf-free-grid > .wf-card:hover{background-size:auto 120%!important}',
      '#wf-free-grid > .wf-card.wf-noimg{background-color:#162a3a}',
      '#wf-free-grid > .wf-card .wf-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '#wf-free-grid > .wf-card:focus-visible{outline:2px solid #6ea0b9;outline-offset:-2px}',
      '#wf-free-grid > .wf-card.wf-busy{opacity:.7;pointer-events:none}',
      '#wf-free-grid > .wf-card.wf-busy .wallpaperInfo{display:initial}',
      '#wf-free-grid > .wf-card.wf-saved .caption{background:rgba(0,0,0,.5)}',
      '#wf-free-grid > .wf-card .wf-checker{position:absolute;top:7px;right:4px;width:20px;height:20px;background:#4f88a5;color:#fff;font-size:12px;line-height:20px;text-align:center;z-index:3;opacity:1}',
      '#wf-free-grid > .wf-card .wf-placeholder{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);font-size:28px;color:rgba(255,255,255,.25)}',
      '#wf-feed-sentinel{grid-column:1/-1;width:100%;height:1px;pointer-events:none}',

      /* native-toolbar sized status / error */
      '#wf-free-grid > .wf-status{grid-column:1/-1;min-height:240px;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;text-align:center;color:rgba(255,255,255,.72);font-size:14px;line-height:1.5}',
      '#wf-free-grid > .wf-status.error{color:#f0b8b8}',
      '#wf-free-grid > .wf-status .wf-retry{height:32px;margin-top:14px;padding:0 14px;border-radius:0;background:#4f88a5;border:1px solid #6ea0b9;color:#fff}',

      /* a single native-styled reload control appears after a download */

      /* native-styled persistent preview panel */
      '#wf-preview-panel [hidden]{display:none!important}',
      '#wf-preview-panel .wf-panel{position:relative;display:flex;flex-direction:column;gap:10px;min-height:100%}',
      '#wf-preview-panel .wf-actions{display:flex;flex-direction:column;gap:8px;margin-top:14px}',
      '#wf-preview-panel .wf-detail-btn{width:100%;height:28px;font-size:13px;border-radius:0;cursor:pointer;transition:background-color .15s ease,border-color .15s ease}',
      '#wf-preview-panel .wf-install{background:#4f88a5;border:1px solid #6ea0b9;color:#fff}',
      '#wf-preview-panel .wf-install:hover:not(:disabled){background:#5d9cbd}',
      '#wf-preview-panel .wf-use{background:#223c4b;border:1px solid #4f88a5;color:#dceef7}',
      '#wf-preview-panel .wf-use:hover:not(:disabled){background:#2d4d63}',
      '#wf-preview-panel .wf-detail-btn:disabled{opacity:.45;cursor:default}',
      '#wf-preview-panel .wf-badge{position:absolute;top:8px;left:8px;z-index:4;padding:2px 6px;background:rgba(10,22,31,.8);border:1px solid rgba(110,160,185,.55);color:#dceef7;font-size:9px;letter-spacing:.7px;line-height:14px;text-transform:uppercase;pointer-events:none}',
      '#wf-preview-panel .wf-subline{display:flex;align-items:center;justify-content:center;gap:6px;min-height:16px;margin-top:4px;font-size:12px;color:rgba(232,241,246,.62)}',
      '#wf-preview-panel .wf-subline-dot{opacity:.45}',
      '#wf-preview-panel .wf-source-text{font-size:10px;letter-spacing:.5px;text-transform:uppercase;color:rgba(232,241,246,.55)}',
      '#wf-preview-panel .wf-links{display:flex;flex-wrap:wrap;gap:5px;margin-top:10px}',
      '#wf-preview-panel .wf-link{flex:1 1 0;min-width:54px;height:26px;display:flex;align-items:center;justify-content:center;gap:4px;padding:0 2px;background:#162a3a;border:1px solid #223c4b;color:#cfe3ee;font-size:11px;line-height:1;cursor:pointer;border-radius:0;transition:background-color .15s ease,border-color .15s ease,color .15s ease}',
      '#wf-preview-panel .wf-link:hover{background:#223c4b;border-color:#4f88a5;color:#fff}',
      '#wf-preview-panel .wf-link:focus-visible{outline:2px solid #8fc7df;outline-offset:1px}',
      '#wf-preview-panel .wf-link .fas{font-size:11px}',
      '#wf-preview-panel .wf-facts{margin-top:12px;border-top:1px solid #223c4b}',
      '#wf-preview-panel .wf-fact{display:flex;align-items:flex-start;gap:10px;padding:7px 0;border-bottom:1px solid rgba(34,60,75,.65);font-size:12px;line-height:1.4}',
      '#wf-preview-panel .wf-fact-label{flex:0 0 58px;color:rgba(232,241,246,.48)}',
      '#wf-preview-panel .wf-fact-value{flex:1 1 auto;min-width:0;color:#dceef7;text-align:right;overflow-wrap:anywhere}',
      '#wf-preview-panel .wf-tags{display:flex;flex-wrap:wrap;gap:4px;justify-content:flex-end}',
      '#wf-preview-panel .wf-tag{max-width:100%;padding:1px 6px;background:#162a3a;border:1px solid #2f5268;color:#bcd8e6;font-size:11px;line-height:16px;cursor:pointer;border-radius:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:background-color .15s ease,border-color .15s ease,color .15s ease}',
      '#wf-preview-panel .wf-tag:hover{background:#223c4b;border-color:#4f88a5;color:#fff}',
      '#wf-preview-panel .wf-tag:focus-visible{outline:2px solid #8fc7df;outline-offset:1px}',
      '#wf-preview-panel .wf-tag-empty{color:rgba(232,241,246,.4)}',
      '#wf-preview-panel .wf-retry{margin-top:4px}',
      '#wf-preview-panel .wf-panel-empty{flex:1 1 auto;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;min-height:240px;color:rgba(232,241,246,.45);font-size:13px;text-align:center}',
      '#wf-preview-panel .wf-panel-empty-icon{font-size:42px;color:rgba(255,255,255,.16)}',
      '#wf-preview-panel .wf-panel-media{position:relative;flex:0 0 auto;height:260px!important;min-height:260px!important;background:#000;overflow:hidden}',
      '#wf-preview-panel .wf-poster{position:absolute;top:0;left:0;width:100%;height:100%;object-fit:contain;background:transparent;z-index:2;transition:opacity .25s ease}',
      '@keyframes wfKenBurns{from{transform:scale(1)}to{transform:scale(1.06)}}',
      'body.wf-free-mode #wf-preview-panel .wf-poster{object-fit:cover;transform-origin:50% 50%;animation:wfKenBurns 14s ease-in-out infinite alternate}',
      '@media (prefers-reduced-motion:reduce){body.wf-free-mode #wf-preview-panel .wf-poster{animation:none}}',
      '#wf-preview-panel .wf-preview-video{position:absolute;top:0;left:0;width:100%;height:100%;object-fit:cover;background:#000;z-index:3;opacity:0;transition:opacity .25s ease;pointer-events:none}',
      '#wf-preview-panel .wf-preview-video.is-on{opacity:1}',
      '#wf-preview-panel .wf-panel-fallback{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);font-size:36px;color:rgba(255,255,255,.18);z-index:2;display:none}',
      '#wf-preview-panel .wf-panel-media.wf-noimg .wf-panel-fallback{display:block}',
      '#wf-preview-panel .wf-type-text{display:inline-block;font-size:12px;color:rgba(232,241,246,.78)}',
      '#wf-preview-panel h2{margin:0;font-size:17px;font-weight:400;line-height:1.3;color:#fff;overflow-wrap:anywhere}',
      '#wf-preview-panel .wf-q:hover{border-color:#6ea0b9;color:#fff}',
      '#wf-preview-panel .wf-q.is-on{background:#4f88a5;border-color:#6ea0b9;color:#fff}',
      '#wf-preview-panel .wf-q:focus-visible{outline:2px solid #8fc7df;outline-offset:2px}',
      '#wf-preview-panel .wf-line{min-height:18px;font-size:12px;line-height:1.5;color:rgba(232,241,246,.66)}',
      '#wf-preview-panel .wf-line:empty{display:none}',
      '#wf-preview-panel .wf-line.ok{color:#bfe3c8}',
      '#wf-preview-panel .wf-line.error{color:#f0b8b8}',
      '#wf-preview-panel .btn:disabled{opacity:.45;cursor:default}',
      '#wf-free-grid > .wf-card .selectBorder{transition:border-color .18s ease}',
      '#wf-free-grid > .wf-card.wf-selected .selectBorder{border:3px solid #6ea0b9}',
      '@keyframes wfPanelIn{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:none}}',
      '#wf-preview-panel .wf-anim{animation:wfPanelIn .22s ease}',

      /* make Discover look like the selected native source tab */
      'body.wf-free-mode .browserSourceButton.sourceOverrideActive:not(.wf-discover-tab){background:#101c26!important;color:inherit!important;border-color:#6ea0b9!important;top:2px!important;padding:2px 4px 0!important;bottom:auto!important}',
      'body.wf-free-mode .browserSourceButton.wf-discover-tab{background:#6ea0b9!important;color:#fff!important;border-color:#6ea0b9!important;top:0!important;padding:2px 4px!important;bottom:1px!important}',

      /* toolbar/grid keep native widths (inside the flex left column):
         forcing 100vw pushed the Mobile/Displays/Settings row and the
         sort droplist underneath the detail panel. */
      'body.wf-free-mode .browseWallpaperBrowseContainerLeft,body.wf-free-mode .browseWallpaperBrowseContainerLeftTop,body.wf-free-mode .browseWallpaperGridParent,body.wf-free-mode .browseWallpaperGridAndNavigationView,body.wf-free-mode .browseWallpaperGridView{max-width:calc(100vw - 36px)!important;min-width:0!important}',
      'body.wf-free-mode .browseWallpaperBrowseContainerLeft{overflow:hidden!important}',

      /* Keep the native Mobile / Displays / Settings row. The native
         .sourceBox flex layout (33% Installed group + space-between) gives
         the exact tab widths/gaps as the Installed page. */

      /* compact search/sort controls for narrow windows */
      '@media (max-width:1100px){',
      'body.wf-free-mode .browseWallpaperSourceContainer,body.wf-free-mode .browseWallpaperSearchContainer{max-width:100%!important;overflow:hidden!important}',
      'body.wf-free-mode .browseWallpaperSearchContainerSearchField{width:180px!important;flex:0 0 180px!important}',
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

  var CATEGORIES = [
    { key: 'trending', label: 'Trending' },
    { key: 'anime', label: 'Anime' },
    { key: 'games', label: 'Games' },
    { key: 'nature', label: 'Nature' },
    { key: 'cars', label: 'Cars' },
    { key: 'space', label: 'Space' },
    { key: 'cyberpunk', label: 'Cyberpunk' },
    { key: 'movies', label: 'Movies' }
  ];

  function ensureCategories() {
    var host = document.getElementById('wf-categories');
    if (host && document.documentElement.contains(host)) return host;
    var fill = q('.browseWallpaperSearchContainerFill');
    if (!fill) return null;
    host = make('span');
    host.id = 'wf-categories';
    host.setAttribute('role', 'tablist');
    host.setAttribute('aria-label', 'Wallpaper categories');
    CATEGORIES.forEach(function (cat) {
      var btn = make('button', 'wf-cat', cat.label);
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('data-topic', cat.key);
      btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        setTopic(cat.key);
      });
      host.appendChild(btn);
    });
    fill.appendChild(host);
    markCategory(state.topic || 'trending');
    return host;
  }

  function markCategory(topic) {
    var host = document.getElementById('wf-categories');
    if (!host) return;
    var chips = qa('.wf-cat', host);
    for (var i = 0; i < chips.length; i++) {
      var on = chips[i].getAttribute('data-topic') === topic;
      chips[i].classList.toggle('is-on', on);
      chips[i].setAttribute('aria-selected', on ? 'true' : 'false');
    }
  }

  function clearSearchInput() {
    var input = q('#browseSearchFilterText');
    if (input && input.value) setInputValue(input, '');
    clearTimeout(searchTimer);
  }

  function setTopic(topic) {
    if (!state.active || !topic) return;
    state.req++;
    invalidateChunk();
    clearSearchInput();
    state.query = '';
    state.searchQuery = '';
    state.loading = false;
    markCategory(topic);
    if (topic === 'trending' && state.trending.length) {
      state.mode = 'trending';
      state.topic = 'trending';
      state.page = 1;
      state.items = state.trending.slice();
      state.hasMore = state.trending.length >= 20;
      state.renderSig = '';
      render();
      scrollGridTop();
      renderPagination();
      selectFirstIfNone();
      setTimeout(function () { loadChunk(true); }, 60);
      return;
    }
    loadDiscoverPage(topic, 1, false);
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

  function placeFallbackPagination(host) {
    host.id = 'wf-free-pagination';
    host.classList.add('wf-pagination-fallback');
    var parent = q('.browseWallpaperGridParent');
    if (!parent) return host;
    if (host.parentElement !== parent) {
      var playlist = q('.browseWallpaperGridPlaylistParent');
      if (playlist && playlist.parentElement === parent) parent.insertBefore(host, playlist);
      else parent.appendChild(host);
    }
    return host;
  }

  function ensurePaginationHost() {
    var host = document.getElementById('wf-free-pagination');
    if (host && document.documentElement.contains(host)) {
      if (host.getClientRects().length) {
        var native = q('.browseWallpaperPagination');
        if (host.classList.contains('wf-pagination-fallback') && native && native.getClientRects().length) {
          native.classList.add('wf-has-our-pagination');
          native.appendChild(host);
          host.classList.remove('wf-pagination-fallback');
        }
        return host;
      }
      return placeFallbackPagination(host);
    }
    var controls = q('.browseWallpaperPagination') || q('.browseWallpaperFooterControls') || q('.browseWallpaperFooter');
    if (controls) {
      if (controls.classList.contains('browseWallpaperPagination')) controls.classList.add('wf-has-our-pagination');
      host = make('span');
      host.id = 'wf-free-pagination';
      controls.appendChild(host);
      if (!host.getClientRects().length) return placeFallbackPagination(host);
      return host;
    }
    return placeFallbackPagination(make('span'));
  }

  function ensurePreviewPanelHost() {
    var host = document.getElementById('wf-preview-panel');
    if (host && document.documentElement.contains(host)) return host;
    var detail = q('.browseWallpaperDetailView');
    host = make('aside');
    host.id = 'wf-preview-panel';
    if (detail) {
      detail.classList.add('wf-has-panel');
      detail.appendChild(host);
    }
    else {
      var view = q('.browseWallpaperGridView');
      if (view) view.appendChild(host);
      else return null;
    }
    return host;
  }

  function scrollGridTop() {
    var view = q('.browseWallpaperGridView');
    if (view) view.scrollTop = 0;
    var inner = q('.wallpaperBrowseInner');
    if (inner) inner.scrollTop = 0;
    if (grid) { try { grid.scrollTop = 0; } catch (e) { } }
  }

  function restoreScroll(el, top) {
    if (!el) return;
    el.scrollTop = top;
    if (window.requestAnimationFrame) {
      requestAnimationFrame(function () { el.scrollTop = top; });
    }
  }

  function ensureLayout() {
    var view = q('.browseWallpaperGridView');
    if (!view) return null;

    // Remove the legacy custom shell if an older build left it in this session.
    var legacy = document.getElementById('wf-free-layout');
    if (legacy && legacy.parentNode) legacy.parentNode.removeChild(legacy);
    layoutEl = null;

    var existingGrid = document.getElementById('wf-free-grid');
    if (existingGrid) grid = existingGrid;
    if (grid && view.contains(grid)) {
      // already hosted
    }
    else if (grid) {
      view.appendChild(grid);
    }
    else {
      grid = make('div');
      grid.id = 'wf-free-grid';
      view.appendChild(grid);
    }
    if (window.MutationObserver && !viewObserver) {
      viewObserver = new MutationObserver(function () {
        if (!state.active) return;
        if (grid && !view.contains(grid)) view.appendChild(grid);
        ensurePaginationHost();
        ensurePreviewPanelHost();
      });
      viewObserver.observe(view, { childList: true });
    }
    copyHostClasses();
    ensurePaginationHost();
    ensurePreviewPanelHost();
    return grid;
  }

  function ensureGrid() {
    return ensureLayout();
  }


  function setStatus(text, kind, retry) {
    if (!grid) return;
    if (text && /^(Loading|Searching)/.test(text) && grid.querySelector('.wf-card')) return;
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
    else if (label && !state.sortDesc) {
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


  // ---------------------------------------------------------------- native cards

  function syncCardInstalled(card) {
    if (!card) return;
    var inst = state.installed[card.getAttribute('data-page')];
    var chk = q('.wf-checker', card);
    card.classList.toggle('wf-saved', !!inst);
    if (inst && !chk) card.appendChild(make('span', 'checker wf-checker', '\u2713'));
    else if (!inst && chk && chk.parentNode) chk.parentNode.removeChild(chk);
  }

  function makeCard(item) {
    var card = make('div', 'browseWallpaperImage installed wf-card' + (item.thumb ? '' : ' wf-noimg'));
    card.setAttribute('role', 'button');
    card.setAttribute('tabindex', '0');
    card.setAttribute('data-source', item.source);
    card.setAttribute('data-page', item.page);
    card.setAttribute('aria-label', item.title);
    card.title = item.title;
    if (item.thumb) observeThumb(card, thumbUrl(item.thumb));

    card.appendChild(make('div', 'selectBorder'));
    if (state.installed[item.page]) {
      card.classList.add('wf-saved');
      card.appendChild(make('span', 'checker wf-checker', '\u2713'));
    }

    var info = make('div', 'wallpaperInfo');
    var caption = make('div', 'caption');
    var row = make('div', 'captionRow');
    row.appendChild(make('span', 'wf-title', item.title));
    caption.appendChild(row);
    info.appendChild(caption);
    card.appendChild(info);

    card.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      openPreview(item, card);
    });
    card.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        openPreview(item, card);
      }
    });
    card.addEventListener('contextmenu', function (ev) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
    });
    return card;
  }

  var thumbObserver = null;

  function loadCardThumb(card) {
    var url = card.getAttribute('data-thumb');
    if (!url) return;
    card.removeAttribute('data-thumb');
    card.style.backgroundImage = 'url(' + url + ')';
  }

  function observeThumb(card, url) {
    card.setAttribute('data-thumb', url);
    if (!window.IntersectionObserver) {
      loadCardThumb(card);
      return;
    }
    if (!thumbObserver) {
      thumbObserver = new IntersectionObserver(function (entries) {
        for (var i = 0; i < entries.length; i++) {
          var entry = entries[i];
          if (!entry.isIntersecting) continue;
          loadCardThumb(entry.target);
          thumbObserver.unobserve(entry.target);
        }
      }, { root: getActiveScroller() || null, rootMargin: '400px 0px' });
    }
    thumbObserver.observe(card);
  }

  var sentinelObserver = null;

  function ensureSentinel() {
    if (!state.active || !grid || !window.IntersectionObserver) return;
    var sentinel = document.getElementById('wf-feed-sentinel');
    if (!sentinel || !grid.contains(sentinel)) {
      sentinel = make('div');
      sentinel.id = 'wf-feed-sentinel';
      sentinel.setAttribute('aria-hidden', 'true');
      grid.appendChild(sentinel);
    }
    if (!sentinelObserver) {
      sentinelObserver = new IntersectionObserver(function (entries) {
        for (var i = 0; i < entries.length; i++) {
          if (!entries[i].isIntersecting) continue;
          if (!state.active || state.chunkLoading || !state.hasMore) continue;
          if (state.lastFillAt && Date.now() - state.lastFillAt < 800) continue;
          loadChunk(false);
        }
      }, { root: getActiveScroller() || grid, rootMargin: '600px 0px' });
    }
    sentinelObserver.observe(sentinel);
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

    var sig = state.mode + '|' + state.page + '|' + state.query + '|' + state.sortLabel + '|' + state.sortDesc + '|' + items.map(function (i) { return i.page; }).join('|');
    if (sig === state.renderSig && grid.querySelectorAll('.wf-card').length === items.length) {
      renderPagination();
      ensureSentinel();
      return;
    }
    state.renderSig = sig;

    if (thumbObserver) { thumbObserver.disconnect(); thumbObserver = null; }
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
      card.classList.add('selected');
          state.drawer.card = card;
        }
      }
      else {
        closePreview();
      }
    }

    renderPagination();
    ensureSentinel();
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
    markCategory(topic);

    if (page === 1) {
      invalidateChunk();
      state.items = [];
      state.hasMore = false;
      state.renderSig = '';
      if (state.drawer) closePreview(false);
      if (grid) grid.innerHTML = '';
      renderPagination();
    }

    var request = ++state.req;
    state.loading = true;
    setStatus(page > 1 ? 'Loading more wallpapers...' : 'Loading free wallpapers...');

    return fetchDiscover(topic, page, force)
      .then(function (data) {
        if (request !== state.req || !state.active) return;
        var items = (data.results || []).map(normalize);
        if (topic === 'trending' && page === 1) state.trending = items.slice();
        var added = page === 1 ? (state.items = items, items.length) : appendItems(state.items, items);
        state.page = data.page || page;
        state.hasMore = !!data.hasMore;
        state.loading = false;
        state.renderSig = '';
        var keepScroll = page > 1 ? (getActiveScroller() || q('.browseWallpaperGridView')) : null;
        var keepTop = keepScroll ? keepScroll.scrollTop : 0;
        render();
        if (keepScroll) restoreScroll(keepScroll, keepTop); else scrollGridTop();
        renderPagination();
        selectFirstIfNone();
        log(topic + ' page ' + state.page + ' loaded', items.length, 'added', added);
        if (page === 1) {
          prefetchDiscover(topic, 2);
          setTimeout(function () { loadChunk(true); }, 120);
        }
      })
      .catch(function (err) {
        if (request !== state.req || !state.active) return;
        state.loading = true;
        setStatus('Loading... starting the wallpaper helper');
        return waitForHelper(10).then(function (ok) {
          if (request !== state.req || !state.active) return;
          state.loading = false;
          if (ok) {
            return loadDiscoverPage(topic, page, true);
          }
          setStatus('The free wallpaper service is offline. Restore Wallpaper Engine or run start.cmd, then Retry.', 'error', function () {
            loadDiscoverPage(topic, page, true);
          });
          renderPagination();
          log('discover page failed', err.message);
        });
      });
  }

  function loadTrending(force) {
    // Page 1 can be served instantly from the cached first page; later
    // pages always fetch fresh (directly, or via the helper fallback).
    if (!force && state.page === 1 && state.trending.length && state.mode === 'trending') {
      state.items = state.trending.slice();
      state.hasMore = state.trending.length >= 20;
      render();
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

    if (page === 1) {
      invalidateChunk();
      state.items = [];
      state.hasMore = false;
      state.renderSig = '';
      if (state.drawer) closePreview(false);
      if (grid) grid.innerHTML = '';
      renderPagination();
    }

    var request = ++state.req;
    state.loading = true;
    setStatus(page > 1 ? 'Loading more results...' : 'Searching 4 free sources...');

    return fetchSearch(query, page)
      .then(function (data) {
        if (request !== state.req || !state.active) return;
        var items = (data.results || []).map(normalize);
        if (page === 1) items = rankSearchResults(query, items);
        var added = page === 1 ? (state.items = items, items.length) : appendItems(state.items, items);
        state.page = data.page || page;
        state.hasMore = !!data.hasMore;
        state.loading = false;
        state.renderSig = '';
        var keepScroll = page > 1 ? (getActiveScroller() || q('.browseWallpaperGridView')) : null;
        var keepTop = keepScroll ? keepScroll.scrollTop : 0;
        render();
        if (keepScroll) restoreScroll(keepScroll, keepTop); else scrollGridTop();
        renderPagination();
        selectFirstIfNone();
        log('search page ' + state.page + ' loaded', query, items.length, 'added', added);
        if (page === 1) {
          prefetchSearch(query, 2);
          setTimeout(function () { loadChunk(true); }, 120);
        }
      })
      .catch(function (err) {
        if (request !== state.req || !state.active) return;
        state.loading = true;
        setStatus('Loading... starting the wallpaper helper');
        return waitForHelper(10).then(function (ok) {
          if (request !== state.req || !state.active) return;
          state.loading = false;
          if (ok) {
            return loadSearchPage(query, page);
          }
          setStatus('Search failed: ' + err.message, 'error', function () { loadSearchPage(query, page); });
          renderPagination();
          log('search failed', err.message);
        });
      });
  }

  function feedCounterText() {
    if (state.legacyMode) return state.items.length + ' / 35,875+';
    if (state.mode === 'search') return state.items.length + ' found';
    return state.items.length + ' loaded · 4 free sources';
  }

  function renderPagination() {
    var host = ensurePaginationHost();
    if (!host) return;
    host.innerHTML = '';
    if (!state.active) return;

    var hint = state.chunkLoading || state.loading ? 'Loading...'
      : (!state.hasMore ? 'All ' + state.items.length + ' loaded' : 'Scroll for more');
    host.appendChild(make('span', 'wf-feed-state', hint));
    host.appendChild(make('span', 'wf-counter', feedCounterText()));
  }

  function invalidateChunk() {
    state.chunkToken++;
    state.chunkLoading = false;
    state.seenKey = '';
    state.seenSet = null;
  }

  function loadChunk(initial) {
    if (!state.active || state.chunkLoading) return;
    if (initial && state.items.length >= CHUNK_SIZE) { renderPagination(); return; }
    var token = ++state.chunkToken;
    var target = (initial || state.items.length < CHUNK_SIZE) ? CHUNK_SIZE : state.items.length + CHUNK_SIZE;
    state.chunkLoading = true;
    renderPagination();

    var lastCount = state.items.length;
    var pages = 0;

    function finish() {
      if (token !== state.chunkToken) return;
      state.chunkLoading = false;
      state.loading = false;
      state.lastFillAt = Date.now();
      renderPagination();
    }

    function step() {
      if (!state.active || token !== state.chunkToken) return;
      if (state.items.length >= target || !state.hasMore || pages >= 6) { finish(); return; }
      pages++;
      var next = state.page + 1;
      var request = state.mode === 'search'
        ? loadSearchPage(state.searchQuery, next)
        : loadDiscoverPage(state.topic || 'trending', next, false);
      Promise.resolve(request).then(function () {
        if (!state.active || token !== state.chunkToken) return;
        if (state.items.length <= lastCount) {
          if (!state.hasMore) { finish(); return; }
          setTimeout(step, 600);
          return;
        }
        lastCount = state.items.length;
        step();
      }, finish);
    }

    step();
  }

  function getActiveScroller() {
    var view = q('.browseWallpaperGridView');
    var inner = q('.wallpaperBrowseInner');
    var candidates = [grid, view, inner];
    for (var i = 0; i < candidates.length; i++) {
      var c = candidates[i];
      if (!c || !c.scrollHeight || !c.clientHeight) continue;
      if (c.scrollHeight > c.clientHeight + 4) return c;
    }
    return null;
  }

  function runSearch(value) {
    if (!state.active) return;
    var query = String(value == null ? '' : value).trim();
    state.query = query;

    if (!query) {
      var topic = state.topic || 'trending';
      var request = ++state.req;
      invalidateChunk();
      markCategory(topic);
      state.mode = topic === 'trending' ? 'trending' : 'topic';
      state.topic = topic;
      state.searchQuery = '';
      state.page = 1;
      if (topic === 'trending' && state.trending.length) {
        state.items = state.trending.slice();
        state.hasMore = state.trending.length >= 20;
        state.loading = false;
        render();
        scrollGridTop();
        renderPagination();
        selectFirstIfNone();
        setTimeout(function () { loadChunk(true); }, 60);
      }
      else {
        loadDiscoverPage(topic, 1, false);
      }
      return;
    }

    loadSearchPage(query, 1);
  }

  // ---------------------------------------------------------------- native detail preview (phase 1)

  var panelEl = null;
  var ui = {};

  function defaultQualities(source) {
    return source === 'desktophut'
      ? [{ value: 'scene', label: 'Scene 4K' }]
      : [{ value: '2160p', label: '4K' }, { value: '1080p', label: 'HD' }];
  }

  function ensurePreviewPanel() {
    var host = q('#wf-preview-panel');
    if (!host) {
      ensurePreviewPanelHost();
      host = q('#wf-preview-panel');
    }
    if (!host) return null;
    if (panelEl && host.contains(panelEl)) return panelEl;

    host.innerHTML = '';
    var panel = make('div', 'wf-panel');

    var empty = make('div', 'wf-panel-empty');
    empty.appendChild(make('span', 'fas fa-image wf-panel-empty-icon'));
    empty.appendChild(make('div', 'wf-panel-empty-text', 'Select a wallpaper to preview'));
    panel.appendChild(empty);

    var media = make('div', 'previewContainer');
    media.id = 'wf-panel-media';
    var mediaInner = make('div', 'browseWallpaperDetailsViewInner');
    var poster = make('img', 'previewImage wf-poster');
    poster.id = 'wf-panel-poster';
    poster.alt = '';
    var fallback = make('span', 'fas fa-image wf-panel-fallback');
    mediaInner.appendChild(poster);
    mediaInner.appendChild(fallback);

    var video = make('video', 'wf-preview-video');
    video.id = 'wf-panel-video';
    video.muted = true;
    video.loop = true;
    video.setAttribute('muted', '');
    video.setAttribute('playsinline', '');
    video.setAttribute('preload', 'metadata');
    video.addEventListener('loadedmetadata', function () {
      if (!state.videoUrl) return;
      if (video.readyState >= 1) {
        state.webmFailStreak = 0;
        log('webm preview ready');
      }
    });
    video.addEventListener('playing', function () {
      if (!state.videoUrl) return;
      video.classList.add('is-on');
      state.webmFailStreak = 0;
      clearWebmTimer();
      log('webm preview playing');
    });
    video.addEventListener('stalled', function () {
      if (state.videoUrl) log('webm preview stalled');
    });
    video.addEventListener('error', function () {
      var failed = state.videoUrl;
      if (!failed) return;
      video.classList.remove('is-on');
      failWebmPreview(failed, 'error');
    });
    mediaInner.appendChild(video);
    media.appendChild(mediaInner);

    var badge = make('span', 'wf-badge');
    badge.id = 'wf-panel-badge';
    badge.hidden = true;
    media.appendChild(badge);
    panel.appendChild(media);

    var info = make('div', 'info');
    var titleRow = make('div', 'infoRow center');
    var title = make('h2');
    title.id = 'wf-panel-title';
    titleRow.appendChild(title);
    info.appendChild(titleRow);

    var subline = make('div', 'wf-subline');
    var typeText = make('span', 'wf-type-text');
    var dot = make('span', 'wf-subline-dot', '\u00b7');
    var sourceText = make('span', 'wf-source-text');
    sourceText.id = 'wf-panel-source-line';
    subline.appendChild(typeText);
    subline.appendChild(dot);
    subline.appendChild(sourceText);
    info.appendChild(subline);
    panel.appendChild(info);

    var actions = make('div', 'wf-actions');
    var installBtn = make('button', 'wf-install wf-detail-btn', 'Install');
    installBtn.type = 'button';
    installBtn.title = 'Install into projects\\myprojects';
    installBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      installCurrent();
    });
    var useBtn = make('button', 'wf-use wf-detail-btn', 'Use wallpaper');
    useBtn.type = 'button';
    useBtn.title = 'Apply this wallpaper';
    useBtn.disabled = true;
    useBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      useCurrent();
    });
    actions.appendChild(installBtn);
    actions.appendChild(useBtn);
    panel.appendChild(actions);

    var links = make('div', 'wf-links');
    links.id = 'wf-links';
    function linkButton(id, icon, label, handler) {
      var btn = make('button', 'wf-link');
      btn.type = 'button';
      btn.id = id;
      btn.title = label;
      btn.setAttribute('aria-label', label);
      btn.appendChild(make('span', 'fas ' + icon));
      btn.appendChild(make('span', 'wf-link-text', label));
      btn.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        handler();
      });
      links.appendChild(btn);
      return btn;
    }
    var openBtn = linkButton('wf-open', 'fa-external-link-alt', 'Open', function () { openSourcePage(state.drawer); });
    var copyBtn = linkButton('wf-copy', 'fa-link', 'Copy', function () { copySourceLink(state.drawer); });
    var folderBtn = linkButton('wf-folder', 'fa-folder-open', 'Folder', function () { showInFolder(state.drawer); });
    folderBtn.hidden = true;
    var moreBtn = linkButton('wf-more', 'fa-search-plus', 'More', function () { moreLikeThis(state.drawer); });
    panel.appendChild(links);

    var facts = make('div', 'wf-facts');
    function factRow(label, id) {
      var row = make('div', 'wf-fact');
      row.appendChild(make('span', 'wf-fact-label', label));
      var value = make('span', 'wf-fact-value');
      if (id) value.id = id;
      row.appendChild(value);
      facts.appendChild(row);
      return value;
    }
    var sourceVal = factRow('Source', 'wf-panel-source');
    var typeVal = factRow('Type', 'wf-panel-type');
    var qualityVal = factRow('Quality', 'wf-panel-quality');
    var sizeVal = factRow('Size', 'wf-panel-size');
    var tagsRow = make('div', 'wf-fact');
    tagsRow.appendChild(make('span', 'wf-fact-label', 'Tags'));
    var tags = make('span', 'wf-fact-value wf-tags');
    tags.id = 'wf-panel-tags';
    tagsRow.appendChild(tags);
    facts.appendChild(tagsRow);
    panel.appendChild(facts);

    var line = make('div', 'wf-line');
    line.setAttribute('role', 'status');
    panel.appendChild(line);

    var retry = make('button', 'wf-retry wf-detail-btn', 'Retry');
    retry.type = 'button';
    retry.id = 'wf-retry';
    retry.hidden = true;
    retry.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (state.lastAction) {
        runGuarded(state.lastAction, true);
        return;
      }
      if (state.drawer) loadPreview(state.drawer);
    });
    panel.appendChild(retry);

    host.appendChild(panel);
    panelEl = panel;
    ui = {
      panel: panel, empty: empty, media: media, poster: poster, video: video,
      badge: badge, info: info, title: title, titleRow: titleRow, typeText: typeText,
      sourceText: sourceText, subline: subline, actions: actions,
      installBtn: installBtn, useBtn: useBtn, links: links, openBtn: openBtn,
      copyBtn: copyBtn, folderBtn: folderBtn, moreBtn: moreBtn, facts: facts,
      sourceVal: sourceVal, typeVal: typeVal, qualityVal: qualityVal, sizeVal: sizeVal,
      tags: tags, line: line, retry: retry
    };
    showPanelEmpty();
    return panel;
  }

  function showPanelEmpty() {
    if (!panelEl || !ui.empty) return;
    stopVideo();
    ui.empty.hidden = false;
    ui.media.hidden = true;
    if (ui.info) ui.info.hidden = true;
    ui.actions.hidden = true;
    if (ui.links) ui.links.hidden = true;
    if (ui.facts) ui.facts.hidden = true;
    if (ui.retry) ui.retry.hidden = true;
    ui.line.hidden = true;
    ui.poster.removeAttribute('src');
    ui.media.classList.remove('wf-noimg');
    ui.line.textContent = '';
  }

  function showPanelDetails() {
    if (!panelEl || !ui.empty) return;
    ui.empty.hidden = true;
    ui.media.hidden = false;
    if (ui.info) ui.info.hidden = false;
    ui.actions.hidden = false;
    if (ui.links) ui.links.hidden = false;
    if (ui.facts) ui.facts.hidden = false;
    ui.line.hidden = false;
  }

  function setPoster(url) {
    if (!ui.poster) return;
    if (!url) {
      ui.poster.removeAttribute('src');
      ui.poster.style.opacity = '';
      return;
    }
    if (ui.poster.getAttribute('src') === url) return;
    ui.poster.style.opacity = '0';
    ui.poster.onload = function () { ui.poster.style.opacity = '1'; };
    ui.poster.onerror = function () { ui.poster.style.opacity = '1'; };
    ui.poster.src = url;
  }

  function animatePanel() {
    [ui.media, ui.info].forEach(function (el) {
      if (!el) return;
      el.classList.remove('wf-anim');
      void el.offsetWidth;
      el.classList.add('wf-anim');
    });
  }

  function openPreview(item, card) {
    if (!item) return;
    if (!ensurePreviewPanel()) return;

    var selected = qa('.wf-card.wf-selected', grid);
    for (var i = 0; i < selected.length; i++) { selected[i].classList.remove('wf-selected'); selected[i].classList.remove('selected'); }
    if (card) { card.classList.add('wf-selected'); card.classList.add('selected'); }

    var existing = state.installed[item.page];
    var sourceLabel = SOURCE_LABEL[item.source] || item.source || 'Free source';
    var d = {
      item: item,
      card: card,
      kind: item.source === 'desktophut' ? 'scene' : 'video',
      preview: '',
      quality: item.source === 'desktophut' ? 'scene' : '2160p',
      installedPath: existing && existing.path ? existing.path : '',
      installedFolder: existing && existing.folder ? existing.folder : '',
      installedType: existing && existing.type ? existing.type : '',
      meta: {
        source: sourceLabel,
        quality: '',
        size: existing && existing.mb ? existing.mb + ' MB' : '',
        tags: []
      },
      busy: false,
      applied: false,
      req: 0
    };
    state.drawer = d;
    state.lastAction = null;

    stopVideo();
    showPanelDetails();
    ui.title.textContent = item.title || 'Untitled wallpaper';
    setPanelLine('');
    if (ui.retry) ui.retry.hidden = true;
    syncDetailButtons(d);

    var thumb = thumbUrl(item.thumb);
    if (thumb) {
      setPoster(thumb);
      ui.media.classList.remove('wf-noimg');
    } else {
      setPoster('');
      ui.media.style.backgroundImage = '';
      ui.media.classList.add('wf-noimg');
    }
    animatePanel();

    loadPreview(d);
  }

  function loadPreview(d) {
    function applyPreview(data) {
      if (state.drawer !== d) return;
      d.kind = data.kind || d.kind;
      if (data.qualities && data.qualities.length) {
        d.quality = data.qualities[0].value;
        d.meta.quality = data.qualities[0].label || data.qualities[0].value;
      }
      if (data.preview) d.preview = data.preview;
      maybePlayPreview(d);
      if (data.poster) {
        var posterUrl = thumbUrl(data.poster);
        if (ui.poster.getAttribute('src') !== posterUrl) setPoster(posterUrl);
        ui.media.classList.remove('wf-noimg');
      }
      if (data.tags && data.tags.length) d.meta.tags = data.tags.slice(0, 3);
      if (data.size != null && data.size !== '') {
        d.meta.size = typeof data.size === 'number' ? data.size + ' MB' : String(data.size);
      }
      updatePanelMeta(d);
      if (data.warning) setPanelLine(data.warning, 'error');
    }

    function previewFailed() {
      if (state.drawer !== d) return;
      stopVideo();
      setPanelLine('Preview unavailable.', 'error');
    }

    // Poster-only: never play video here (WE CEF crashes on <video>).
    directPreview(d.item)
      .then(applyPreview)
      .catch(function (err) {
        log('direct preview failed, falling back to helper', err.message);
        return api('/api/preview?source=' + encodeURIComponent(d.item.source) + '&page=' + encodeURIComponent(d.item.page))
          .then(applyPreview)
          .catch(previewFailed);
      });
  }

  function clearWebmTimer() {
    if (webmTimer) {
      clearTimeout(webmTimer);
      webmTimer = 0;
    }
  }

  function failWebmPreview(url, reason) {
    if (!url || state.videoUrl !== url || state.webmFailed[url]) return;
    state.webmFailed[url] = true;
    state.webmFailStreak += 1;
    if (state.webmFailStreak >= 3 && state.webmAllowed) {
      state.webmAllowed = false;
      log('webm previews disabled for this session after 3 failures');
    }
    log('webm preview failed', reason, url);
    stopVideo();
  }

  function startWebmTimer(url) {
    clearWebmTimer();
    webmTimer = setTimeout(function () {
      webmTimer = 0;
      if (state.videoUrl !== url) return;
      var video = ui.video;
      if (!video) return;
      if (video.classList.contains('is-on')) {
        state.webmFailStreak = 0;
        return;
      }
      failWebmPreview(url, 'timeout');
    }, WEBM_STALL_MS);
  }

  function maybePlayPreview(d) {
    if (!d || !d.preview || !/\.webm(?:[?#]|$)/i.test(d.preview)) {
      stopVideo();
      return;
    }
    if (!state.webmAllowed || state.webmFailed[d.preview]) {
      stopVideo();
      return;
    }
    setVideoSource(d.preview);
  }

  function setVideoSource(url) {
    var video = ui.video;
    if (!video) return;
    if (!url) { stopVideo(); return; }
    try { video.muted = true; } catch (e) { }
    if (state.videoUrl === url && video.getAttribute('data-src') === url) {
      try {
        var same = video.play();
        if (same && same.catch) same.catch(function () { });
      } catch (e) { }
      startWebmTimer(url);
      return;
    }
    stopVideo();
    state.videoUrl = url;
    video.setAttribute('data-src', url);
    video.classList.remove('is-on');
    video.src = url;
    startWebmTimer(url);
    try {
      var playing = video.play();
      if (playing && playing.catch) {
        playing.catch(function (err) {
          if (state.videoUrl !== url) return;
          if (err && err.name === 'NotSupportedError') failWebmPreview(url, 'unsupported');
        });
      }
    } catch (e) {
      failWebmPreview(url, e.message);
    }
  }

  function stopVideo() {
    clearWebmTimer();
    state.videoUrl = '';
    var video = ui.video;
    if (!video) return;
    video.classList.remove('is-on');
    video.removeAttribute('data-src');
    try { video.pause(); } catch (e) { }
    video.removeAttribute('src');
    try { video.load(); } catch (e) { }
  }

  function closePreview(restoreFocus) {
    stopVideo();
    var card = state.drawer && state.drawer.card;
    state.drawer = null;
    var selected = qa('.wf-card.wf-selected', grid);
    for (var i = 0; i < selected.length; i++) { selected[i].classList.remove('wf-selected'); selected[i].classList.remove('selected'); }
    if (panelEl) showPanelEmpty();
    if (restoreFocus !== false && card && card.focus) {
      try { card.focus(); } catch (e) { }
    }
  }

  function selectFirstIfNone() {
    if (state.searchFocused) return;
    var active = document.activeElement;
    if (active && active.id === 'browseSearchFilterText') return;
    if (state.drawer || !state.items.length) return;
    var items = sortedItems();
    if (!items.length) return;
    openPreview(items[0], q('.wf-card', grid));
  }


  function fireInput(input) {
    if (!input) return;
    var ev;
    try { ev = new Event('input', { bubbles: true }); }
    catch (e) { ev = document.createEvent('Event'); ev.initEvent('input', true, false); }
    input.dispatchEvent(ev);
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

  function setPanelLine(text, kind) {
    if (!ui.line) return;
    ui.line.textContent = text || '';
    ui.line.classList.toggle('ok', kind === 'ok');
    ui.line.classList.toggle('error', kind === 'error');
    ui.line.hidden = !text;
  }

  function setFactValue(el, value) {
    if (!el) return;
    el.textContent = value == null || value === '' ? '\u2014' : String(value);
  }

  function panelKindLabel(d) {
    if (!d) return '\u2014';
    if (d.kind === 'scene') return 'Scene';
    if (d.kind === 'webm') return 'WebM video';
    return 'Video';
  }

  function updatePanelMeta(d) {
    if (!d) return;
    var meta = d.meta || {};
    var source = meta.source || SOURCE_LABEL[d.item.source] || d.item.source || '';
    var typeLabel = panelKindLabel(d);
    setFactValue(ui.sourceVal, source);
    setFactValue(ui.typeVal, typeLabel);
    setFactValue(ui.qualityVal, meta.quality);
    setFactValue(ui.sizeVal, meta.size);
    if (ui.badge) {
      ui.badge.textContent = source;
      ui.badge.hidden = !source;
    }
    if (ui.sourceText) ui.sourceText.textContent = source;
    if (ui.typeText) ui.typeText.textContent = typeLabel;
    if (ui.tags) {
      var tagList = meta.tags || [];
      var sig = d.item.page + '|' + tagList.join('|');
      if (ui.tags.getAttribute('data-sig') !== sig) {
        ui.tags.setAttribute('data-sig', sig);
        ui.tags.innerHTML = '';
        if (!tagList.length) {
          ui.tags.appendChild(make('span', 'wf-tag-empty', '\u2014'));
        }
        else {
          tagList.forEach(function (tag) {
            var btn = make('button', 'wf-tag', tag);
            btn.type = 'button';
            btn.title = 'More like ' + tag;
            btn.addEventListener('click', function (ev) {
              ev.preventDefault();
              ev.stopPropagation();
              moreLikeThis(d, tag);
            });
            ui.tags.appendChild(btn);
          });
        }
      }
    }
  }

  function syncDetailButtons(d) {
    if (!ui.installBtn || !ui.useBtn) return;
    var installed = !!(d && d.installedPath);
    ui.installBtn.textContent = installed ? 'Reinstall' : 'Install';
    ui.installBtn.disabled = !!(d && d.busy);
    ui.useBtn.disabled = !installed || !!(d && d.busy);
    ui.useBtn.textContent = d && d.applied ? 'Applied' : 'Use wallpaper';
    if (ui.folderBtn) ui.folderBtn.hidden = !installed;
    updatePanelMeta(d);
  }

  function copyText(text) {
    function legacyCopy() {
      var area = make('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      area.style.opacity = '0';
      document.body.appendChild(area);
      var ok = false;
      try { area.select(); ok = document.execCommand('copy'); } catch (e) { ok = false; }
      if (area.parentNode) area.parentNode.removeChild(area);
      return ok;
    }
    // CEF can leave navigator.clipboard promises pending (no permission prompt).
    // execCommand is synchronous and reliable inside the Wallpaper Engine UI.
    var legacyOk = false;
    try { legacyOk = legacyCopy(); } catch (e) { legacyOk = false; }
    if (legacyOk) return Promise.resolve(true);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        return Promise.race([
          navigator.clipboard.writeText(text).then(function () { return true; }, function () { return false; }),
          new Promise(function (resolve) { setTimeout(function () { resolve(false); }, 800); })
        ]);
      } catch (e) { }
    }
    return Promise.resolve(false);
  }

  function copySourceLink(d) {
    if (!d || !d.item || !d.item.page) return Promise.resolve(false);
    return copyText(d.item.page).then(function (ok) {
      setPanelLine(ok ? 'Link copied.' : 'Could not copy the link.', ok ? 'ok' : 'error');
      return ok;
    }).catch(function () {
      setPanelLine('Could not copy the link.', 'error');
      return false;
    });
  }

  function openSourcePage(d) {
    if (!d || !d.item || !d.item.page) return;
    api('/api/open', { method: 'POST', body: JSON.stringify({ url: d.item.page }) })
      .then(function () { setPanelLine('Opened in your browser.', 'ok'); })
      .catch(function (err) {
        log('open source failed', err.message);
        copySourceLink(d).then(function () {
          setPanelLine('Link copied \u2014 open it in your browser.', 'ok');
        });
      });
  }

  function showInFolder(d) {
    if (!d || !d.installedPath) return;
    var folder = d.installedFolder || d.installedPath;
    if (!d.installedFolder && /project\.json$/i.test(folder)) folder = folder.replace(/[\\\/][^\\\/]+$/, '');
    api('/api/reveal', { method: 'POST', body: JSON.stringify({ path: folder }) })
      .then(function () { setPanelLine('Showing in Explorer.', 'ok'); })
      .catch(function (err) {
        log('reveal failed', err.message);
        setPanelLine('Could not open the folder: ' + err.message, 'error');
      });
  }

  function moreLikeThis(d, tag) {
    if (!d) return;
    var query = tag || (d.meta && d.meta.tags && d.meta.tags[0]) || '';
    if (!query) {
      var words = String(d.item.title || '').replace(/[^\w\s'-]/g, ' ').split(/\s+/).filter(function (w) { return !!w; });
      query = words.slice(0, 3).join(' ');
    }
    if (!query) return;
    var input = q('#browseSearchFilterText');
    if (input) {
      setInputValue(input, query);
      clearTimeout(searchTimer);
      try { input.focus(); } catch (e) { }
    }
    runSearch(query);
    log('more like this', query);
  }

  function nativePath(value) {
    return String(value || '').replace(/\\/g, '/');
  }

  function nativeFileName(value) {
    var path = nativePath(value).toLowerCase();
    var slash = path.lastIndexOf('/');
    return slash >= 0 ? path.slice(slash + 1) : path;
  }

  function sameNativeFile(a, b) {
    var left = nativePath(a).toLowerCase();
    var right = nativePath(b).toLowerCase();
    if (!left || !right) return false;
    if (left === right) return true;
    var name = nativeFileName(left);
    // project.json is used by every scene project; only an exact path match
    // is safe for scenes.
    if (!name || name === 'project.json') return false;
    return name === nativeFileName(right);
  }

  function applyNativeBrowseScope() {
    var scope = null;
    try {
      var el = q('.browseWallpaperGridParent') || q('.browseWallpaperSearchContainer') || document.body;
      scope = window.angular && window.angular.element(el).scope();
    } catch (e) { }
    if (scope) {
      try {
        if (scope.$applyAsync) scope.$applyAsync(function () { });
        else if (scope.$apply) scope.$apply();
      } catch (e) { log('installed push apply failed', e.message); }
    }
  }

  function registerInstalled(item, data, quiet) {
    try {
      var ctrl = window.browseWallpapersCtrl;
      if (!ctrl || !item || !data) return false;
      var file = nativePath(data.path || (data.entry && data.entry.path) || '');
      if (!file) return false;
      var rawType = String(data.type || (data.entry && data.entry.type) || 'video').toLowerCase();
      var nativeType = rawType === 'scene' ? 'Scene' : 'Video';
      var thumb = thumbUrl(item.thumb || (data.entry && data.entry.thumb) || '');
      var installedAt = Date.parse(
        data.installedAt || (data.entry && data.entry.installedAt) || item.installedAt || ''
      );
      if (!isFinite(installedAt)) installedAt = Date.now();
      var installedStamp = Math.floor(installedAt / 1000);
      var entry = {
        file: file,
        title: data.title || item.title || 'Untitled wallpaper',
        preview: thumb || 'images/preview_local.jpg',
        previewsmall: thumb || 'images/preview_local.jpg',
        tags: 'Everyone,Local,' + nativeType,
        local: true,
        localAndExternal: true,
        status: 'installed',
        type: nativeType,
        typelabel: rawType === 'scene' ? 'ui_workshop_tags_local_scene' : 'ui_workshop_tags_local_video',
        filesize: Math.round((Number(data.mb) || 0) * 1048576),
        subscriptiondate: installedStamp,
        updatedate: installedStamp,
        favorite: false,
        rating: 0,
        requestedThumbnail: !!thumb
      };
      function mergeEntry(list) {
        if (!list) return false;
        var first = -1;
        for (var i = 0; i < list.length; i++) {
          if (!list[i] || !sameNativeFile(list[i].file, file)) continue;
          if (first < 0) {
            first = i;
            var existing = list[i];
            existing.title = entry.title || existing.title;
            existing.local = true;
            existing.localAndExternal = true;
            existing.status = 'installed';
            existing.type = entry.type;
            existing.typelabel = entry.typelabel;
            existing.tags = entry.tags;
            existing.filesize = entry.filesize;
            existing.subscriptiondate = entry.subscriptiondate;
            existing.updatedate = entry.updatedate;
            existing.requestedThumbnail = !!thumb;
            if (thumb) {
              existing.preview = thumb;
              existing.previewsmall = thumb;
            }
          } else {
            list.splice(i, 1);
            i--;
          }
        }
        if (first >= 0) return false;
        list.unshift(entry);
        return true;
      }
      var pushed = mergeEntry(ctrl.wallpapers);
      mergeEntry(ctrl.sortedWallpapersPrePagination);
      mergeEntry(ctrl.sortedWallpapers);
      if (!quiet) {
        applyNativeBrowseScope();
        log('registered installed wallpaper', entry.title, file);
      }
      return pushed;
    } catch (err) {
      log('register installed failed', err.message);
      return false;
    }
  }

  function reportActionFailure(d, prefix, err) {
    if (!d || state.drawer !== d) return;
    d.busy = false;
    syncDetailButtons(d);
    var msg = String((err && err.message) || '');
    if (err && err.code === 'offline') {
      setPanelLine('Helper offline \u2014 restore Wallpaper Engine (or run start.cmd), then Retry.', 'error');
    } else {
      setPanelLine(prefix + (msg ? ': ' + msg : '.'), 'error');
    }
    if (ui.retry) ui.retry.hidden = false;
    log(prefix.toLowerCase(), msg);
  }

  function runGuarded(action, forceCheck) {
    var d = state.drawer;
    if (!d || d.busy) return;
    state.lastAction = action;
    d.busy = true;
    syncDetailButtons(d);
    if (ui.retry) ui.retry.hidden = true;
    setPanelLine('Checking helper...');
    waitForHelper(10, function () { setPanelLine('Starting the wallpaper helper...'); }).then(function (ok) {
      if (state.drawer !== d) { d.busy = false; return; }
      if (!ok) {
        d.busy = false;
        syncDetailButtons(d);
        setPanelLine('Helper offline \u2014 restore Wallpaper Engine (or run start.cmd), then Retry.', 'error');
        if (ui.retry) ui.retry.hidden = false;
        return;
      }
      d.busy = false;
      action();
    });
  }

  function installCurrent() {
    var d = state.drawer;
    if (!d || d.busy) return;
    runGuarded(function () { performInstall(d); });
  }

  function performInstall(d) {
    if (!d || d.busy) return;
    d.busy = true;
    d.applied = false;
    syncDetailButtons(d);
    if (ui.retry) ui.retry.hidden = true;
    setPanelLine('Downloading into myprojects...');
    api('/api/download', { method: 'POST', body: JSON.stringify({ source: d.item.source, page: d.item.page, title: d.item.title, thumb: d.item.thumb, quality: d.quality }) })
      .then(function (data) {
        if (state.drawer !== d) return;
        d.busy = false;
        if (!data || !data.ok) {
          syncDetailButtons(d);
          setPanelLine('Install failed' + (data && data.error ? ': ' + data.error : '.'), 'error');
          if (ui.retry) ui.retry.hidden = false;
          return;
        }
        state.lastAction = null;
        if (data.entry) state.installed[d.item.page] = data.entry;
        else state.installed[d.item.page] = { page: d.item.page, source: d.item.source, title: d.item.title, path: data.path, folder: data.folder, type: data.type, thumb: d.item.thumb };
        d.installedPath = data.path || (data.entry && data.entry.path) || '';
        d.installedFolder = data.folder || (data.entry && data.entry.folder) || d.installedFolder;
        d.installedType = data.type || d.kind;
        if (data.mb != null) d.meta.size = data.mb + ' MB';
        registerInstalled(d.item, data);
        syncDetailButtons(d);
        syncCardInstalled(d.card);
        var parts = [(data.existing ? 'Already installed' : 'Installed'), d.installedType || panelKindLabel(d)];
        if (data.mb != null) parts.push(data.mb + ' MB');
        setPanelLine(parts.join(' \u00b7 '), 'ok');
      })
      .catch(function (err) {
        reportActionFailure(d, 'Install failed', err);
      });
  }

  function useCurrent() {
    var d = state.drawer;
    if (!d || d.busy || !d.installedPath) return;
    runGuarded(function () { performUse(d); });
  }

  function performUse(d) {
    if (!d || d.busy) return;
    d.busy = true;
    syncDetailButtons(d);
    if (ui.retry) ui.retry.hidden = true;
    setPanelLine('Applying wallpaper...');
    api('/api/use', { method: 'POST', body: JSON.stringify({ path: d.installedPath }) })
      .then(function (data) {
        if (state.drawer !== d) return;
        d.busy = false;
        if (data && data.ok && data.applied) {
          state.lastAction = null;
          d.applied = true;
          syncDetailButtons(d);
          setPanelLine('Applied to your desktop.', 'ok');
        }
        else {
          syncDetailButtons(d);
          setPanelLine('Apply failed.', 'error');
          if (ui.retry) ui.retry.hidden = false;
        }
      })
      .catch(function (err) {
        reportActionFailure(d, 'Apply failed', err);
      });
  }

  function registerLibraryEntries() {
    var ctrl = window.browseWallpapersCtrl;
    if (!ctrl) return false;
    var entries = state.libraryEntries || [];
    var added = 0;
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      // Wallpaper Engine already discovers scene folders that contain a
      // project.json. Re-adding those would duplicate them in Installed.
      if (entry && String(entry.type || '').toLowerCase() === 'scene') continue;
      if (registerInstalled(entry, entry, true)) added++;
    }
    if (added) {
      try {
        if (typeof ctrl.sortWallpapers === 'function') ctrl.sortWallpapers();
      } catch (e) { log('native sort deferred', e.message); }
      log('registered local library', added, 'videos');
    }
    if (entries.length) applyNativeBrowseScope();
    return true;
  }

  function localPreviewUrl(file) {
    return API + '/api/localpreview?path=' + encodeURIComponent(nativePath(file));
  }

  function isPlaceholderPreview(value) {
    var text = String(value || '').trim();
    return !text || /preview_local\.jpg|preview_url\.jpg|nopreview\.jpg/i.test(text);
  }

  // Native local wallpapers (loose videos and local project copies) are born
  // with images/preview_local.jpg. Wallpaper Engine only updates previewsmall
  // from its thumbnail cache, so both the playlist strip and the Choose
  // Display boxes keep the grey monitor icon. Point both fields at the
  // helper, which serves the project's preview.jpg or an ffmpeg cover frame.
  function hydrateWallpaperPreview(wallpaper) {
    if (!wallpaper || !wallpaper.file) return false;
    var file = nativePath(wallpaper.file);
    if (!/^[a-z]:\//i.test(file) && !/^projects\//i.test(file)) return false;

    var preview = String(wallpaper.preview || '');
    var small = String(wallpaper.previewsmall || '');
    var needPreview = isPlaceholderPreview(preview);
    var needSmall = isPlaceholderPreview(small);
    if (!needPreview && !needSmall) return false;

    var url = localPreviewUrl(file);
    var changed = false;
    if (needPreview && preview !== url) { wallpaper.preview = url; changed = true; }
    if (needSmall && small !== url) { wallpaper.previewsmall = url; changed = true; }
    return changed;
  }

  function hydratePlaylistCovers(force) {
    checkHelper(force).then(function (online) {
      if (online) hydratePlaylistCoversNow();
    });
  }

  function hydratePlaylistCoversNow() {
    try {
      var ctrl = window.browseWallpapersCtrl;
      if (!ctrl) return false;

      var seen = [];
      var changed = 0;

      function visitWallpaper(wallpaper) {
        if (!wallpaper || typeof wallpaper !== 'object' || seen.indexOf(wallpaper) >= 0) return;
        seen.push(wallpaper);
        if (hydrateWallpaperPreview(wallpaper)) changed++;
      }

      function visitPlaylist(playlist) {
        if (!playlist || !playlist.items) return;
        for (var i = 0; i < playlist.items.length; i++) {
          var item = playlist.items[i];
          if (!item) continue;
          visitWallpaper(item.wallpaper);
          if (item.stub) visitWallpaper(item.stub.wallpaper);
        }
      }

      function visitMonitor(monitor) {
        if (!monitor || typeof monitor !== 'object') return;
        visitWallpaper(monitor.wallpaper);
        if (monitor.group) {
          visitWallpaper(monitor.group.wallpaper);
          visitPlaylist(monitor.group.playlist);
        }
        visitPlaylist(monitor.playlist);
      }

      if (ctrl.wallpapers) {
        for (var i = 0; i < ctrl.wallpapers.length; i++) visitWallpaper(ctrl.wallpapers[i]);
      }
      if (ctrl.monitors) {
        for (var m = 0; m < ctrl.monitors.length; m++) visitMonitor(ctrl.monitors[m]);
      }
      if (ctrl.monitorGroups) {
        var groups = ctrl.monitorGroups;
        if (groups.length) {
          for (var g = 0; g < groups.length; g++) {
            visitWallpaper(groups[g] && groups[g].wallpaper);
            visitPlaylist(groups[g] && groups[g].playlist);
          }
        }
        else {
          for (var key in groups) {
            if (!Object.prototype.hasOwnProperty.call(groups, key)) continue;
            visitWallpaper(groups[key] && groups[key].wallpaper);
            visitPlaylist(groups[key] && groups[key].playlist);
          }
        }
      }
      visitMonitor(ctrl.selectedMonitor);

      if (changed) {
        applyNativeBrowseScope();
        try {
          var host = q('.browseMonitorSelectionContainer');
          var scope = host && window.angular && window.angular.element(host).scope();
          if (scope && scope.$applyAsync) scope.$applyAsync(function () { });
        } catch (e) { }
        log('local previews filled', changed);
      }
      return true;
    } catch (e) {
      log('local previews failed', e.message);
      return false;
    }
  }

  function watchPlaylistCovers() {
    var container = q('#PlaylistContainer');
    if (!container) return;
    if (!window.MutationObserver) { hydratePlaylistCovers(); return; }
    if (playlistCoverObserver) playlistCoverObserver.disconnect();
    playlistCoverObserver = new MutationObserver(function () {
      clearTimeout(playlistCoverTimer);
      playlistCoverTimer = setTimeout(function () { hydratePlaylistCovers(); }, 120);
    });
    playlistCoverObserver.observe(container, { childList: true, subtree: true });
    hydratePlaylistCovers(true);
  }

  function watchMonitorCovers() {
    document.addEventListener('click', function () {
      clearTimeout(monitorCoverTimer);
      monitorCoverTimer = setTimeout(function () {
        if (q('.browseMonitorSelectionContainer')) hydratePlaylistCovers(true);
      }, 350);
    }, true);
  }

  function saveLibraryCache(entries) {
    try {
      window.localStorage.setItem(LIBRARY_CACHE_KEY, JSON.stringify(entries || []));
    } catch (e) { log('library cache write failed', e.message); }
  }

  function loadLibraryCache() {
    try {
      var raw = window.localStorage.getItem(LIBRARY_CACHE_KEY);
      if (!raw) return;
      var entries = JSON.parse(raw);
      if (!entries || !entries.length) return;
      state.libraryEntries = entries;
      var map = {};
      for (var i = 0; i < entries.length; i++) {
        if (entries[i] && entries[i].page) map[entries[i].page] = entries[i];
      }
      if (!Object.keys(state.installed).length) state.installed = map;
      registerLibraryEntries();
      log('loaded local library cache', entries.length);
    } catch (e) { log('library cache read failed', e.message); }
  }

  function hydrateLibrary() {
    api('/api/library')
      .then(function (data) {
        var map = {};
        var entries = (data && data.entries) || [];
        state.libraryEntries = entries;
        saveLibraryCache(entries);
        for (var i = 0; i < entries.length; i++) {
          if (entries[i] && entries[i].page) map[entries[i].page] = entries[i];
        }
        state.installed = map;
        registerLibraryEntries();
        var d = state.drawer;
        if (d) {
          var entry = map[d.item.page];
          d.installedPath = entry ? entry.path : '';
          d.installedFolder = entry && entry.folder ? entry.folder : '';
          d.installedType = entry ? entry.type : '';
          if (entry && entry.mb != null) d.meta.size = entry.mb + ' MB';
          syncDetailButtons(d);
        }
        var cards = qa('.wf-card', grid);
        for (var ci = 0; ci < cards.length; ci++) syncCardInstalled(cards[ci]);
      })
      .catch(function (err) { log('library failed', err.message); });
  }

  function hydrateLibraryWhenReady(attempt) {
    attempt = attempt || 0;
    if (window.browseWallpapersCtrl) {
      hydrateLibrary();
      return;
    }
    if (attempt < 60) {
      setTimeout(function () { hydrateLibraryWhenReady(attempt + 1); }, 250);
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
      setTimeout(function () { enterFreeMode(tab); }, 200);
      return;
    }

    enterTries = 0;
    ensureStyle();
    state.active = true;
    state.enteredAt = Date.now();
    if (state.exitTimer) { clearTimeout(state.exitTimer); state.exitTimer = null; }
    invalidateChunk();
    state.query = '';
    state.page = 1;
    state.mode = 'trending';
    state.topic = 'trending';
    state.searchQuery = '';
    state.hasMore = false;
    document.body.classList.add('wf-free-mode');
    markDiscoverTab(tab);
    ensureCategories();
    markCategory(state.topic || 'trending');

    grid = ensureGrid();
    if (grid) {
      if (layoutEl) layoutEl.style.display = '';
      grid.style.display = '';
      copyHostClasses();
    }

    var input = q('#browseSearchFilterText');
    if (input) {
      if (state.placeholder == null) state.placeholder = input.getAttribute('placeholder') || '';
      setInputValue(input, '');
    }

    if (state.trending.length) {
      state.items = state.trending.slice();
      state.hasMore = state.trending.length >= 20;
    }
    else {
      loadTrending(false);
    }

    syncSortFromUi();
    setTimeout(function () { loadChunk(true); }, 80);
    hydrateLibrary();
    watchPlaylistCovers();
    log('free discover opened');
  }

  function recentlyEntered() {
    return state.enteredAt && (Date.now() - state.enteredAt < 2500);
  }

  function exitFreeMode() {
    if (!state.active) return;
    stopVideo();
    state.active = false;
    state.req++;
    invalidateChunk();
    document.body.classList.remove('wf-free-mode');
    if (discoverTab) discoverTab.classList.remove('wf-discover-tab');
    if (layoutEl) layoutEl.style.display = 'none';
    if (grid) grid.style.display = 'none';

    var input = q('#browseSearchFilterText');
    if (input) {
      setInputValue(input, '');
      if (state.placeholder != null) input.setAttribute('placeholder', state.placeholder);
    }
    state.query = '';
    clearTimeout(searchTimer);
    resetNativeLayout();
    state.enteredAt = 0;
    state.exitedAt = Date.now();
    if (state.exitTimer) { clearTimeout(state.exitTimer); state.exitTimer = null; }
    log('free discover closed');
  }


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
        if (!event.isTrusted && state.exitedAt && (Date.now() - state.exitedAt < 3000)) {
          log('ignored programmatic explore click (cooldown)');
          return;
        }
        enterFreeMode(tab);
        return;
      }
      registerLibraryEntries();
      hydrateLibrary();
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

    if (state.active && target.closest('.filterBtn')) {
      event.preventDefault();
      event.stopPropagation();
      if (event.stopImmediatePropagation) event.stopImmediatePropagation();
      var filterInput = q('#browseSearchFilterText');
      if (filterInput) filterInput.focus();
      return;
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
    searchTimer = setTimeout(function () { runSearch(value); }, 650);
  }

  function onDocumentFocusIn(event) {
    if (event.target && event.target.id === 'browseSearchFilterText') state.searchFocused = true;
  }

  function onDocumentFocusOut(event) {
    if (!event.target || event.target.id !== 'browseSearchFilterText') return;
    setTimeout(function () {
      var active = document.activeElement;
      state.searchFocused = !!(active && active.id === 'browseSearchFilterText');
    }, 0);
  }

  function onDocumentKeyDown(event) {
    if (state.drawer && event.key === 'Escape') {
      event.preventDefault();
      if (event.stopImmediatePropagation) event.stopImmediatePropagation();
      closePreview();
      return;
    }

    if (!state.active) return;

    // test hooks removed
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
    if (state.active && !recentlyEntered() && location.hash.indexOf('browsewallpapers') === -1) {
      if (state.exitTimer) clearTimeout(state.exitTimer);
      state.exitTimer = setTimeout(function () {
        state.exitTimer = null;
        if (state.active && location.hash.indexOf('browsewallpapers') === -1) exitFreeMode();
      }, 1200);
    }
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
    document.addEventListener('focusin', onDocumentFocusIn, true);
    document.addEventListener('focusout', onDocumentFocusOut, true);
    document.addEventListener('keydown', onDocumentKeyDown, true);

    window.addEventListener('hashchange', onHashChange);

    // Native Installed only knows about local projects it scanned itself.
    // Rehydrate our library into its controller on every UI start so video
    // wallpapers survive a restart even if Discover is never opened.
    loadLibraryCache();
    setTimeout(function () { hydrateLibraryWhenReady(0); }, 300);
    setTimeout(function () { if (state.libraryEntries.length) registerLibraryEntries(); }, 2500);
    setTimeout(function () { if (state.libraryEntries.length) registerLibraryEntries(); }, 6000);
    // Fill placeholder playlist / Choose Display previews from project
    // preview.jpg files or cached ffmpeg covers as Angular builds them.
    setTimeout(watchPlaylistCovers, 600);
    setTimeout(watchPlaylistCovers, 2500);
    setTimeout(function () { hydratePlaylistCovers(true); }, 6000);
    setInterval(function () { hydratePlaylistCovers(); }, 8000);
    watchMonitorCovers();

    window.__wf = {
      enter: enterFreeMode,
      exit: exitFreeMode,
      search: runSearch,
      preview: openPreview,
      closePreview: closePreview,
      state: state,
      render: render
    };
    log('native Discover script ready');
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
