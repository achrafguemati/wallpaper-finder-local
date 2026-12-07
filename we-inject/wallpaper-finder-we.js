/* Wallpaper Finder inside Wallpaper Engine's Discover tab.
   Installed by wallpaper-finder\we-inject\install.ps1.
   This only adds an overlay to the UI; it does not modify Wallpaper Engine data.

   The overlay is deliberately invisible: it is just a transparent iframe that
   starts exactly below WE's source tabs. The finder inside it is styled like
   WE's native browse page (same winter background through transparency, same
   form controls and wallpaper tiles), so Discover looks like part of the app. */
(function () {
  'use strict';

  var FINDER = 'http://localhost:17890/';
  var DISCOVER_SEL = '[ng-click*="setListSourceRecorded(\'explore\')"]';
  var SOURCE_SEL = '[ng-click*="setListSource"]';

  var overlay = null;
  var frame = null;
  var open = false;

  function q(sel) { return document.querySelector(sel); }

  function ensureStyle() {
    if (document.getElementById('wf-we-style')) return;
    var style = document.createElement('style');
    style.id = 'wf-we-style';
    style.textContent = [
      '#wf-we-overlay{position:fixed;left:0;top:0;z-index:9000;display:flex;background:transparent;}',
      '#wf-we-overlay[hidden]{display:none;}',
      '.wf-we-frame{display:block;flex:1 1 auto;width:100%;height:100%;border:0;background:transparent;color-scheme:dark;}'
    ].join('');
    (document.head || document.documentElement).appendChild(style);
  }

  function build() {
    var client = q('.clientArea');
    if (!client) return false;
    ensureStyle();

    overlay = document.createElement('div');
    overlay.id = 'wf-we-overlay';
    overlay.hidden = true;
    overlay.innerHTML =
      '<iframe class="wf-we-frame" title="Free animated wallpapers" allowtransparency="true" ' +
      'allow="autoplay; fullscreen" referrerpolicy="no-referrer"></iframe>';

    client.appendChild(overlay);
    frame = overlay.querySelector('iframe');

    return true;
  }

  function skinKey() {
    var link = document.getElementById('mainStyle');
    return (link && link.getAttribute('skin-key')) || 'winter';
  }

  function load(force) {
    if (!frame) return;
    if (!force && frame.getAttribute('src')) return;
    frame.setAttribute(
      'src',
      FINDER + '?embedded=1&skin=' + encodeURIComponent(skinKey()) + '&v=' + Date.now()
    );
  }

  function position() {
    if (!overlay) return;
    var client = q('.clientArea');
    var source = q('.browseWallpaperSourceContainer');
    if (!client || !source) return;
    var c = client.getBoundingClientRect();
    var s = source.getBoundingClientRect();
    var top = Math.max(0, Math.round(s.bottom));
    var left = Math.max(0, Math.round(c.left));
    var width = Math.max(320, Math.min(c.width, window.innerWidth - left));
    var height = Math.max(200, window.innerHeight - top);

    // Pin the iframe to the visible part of the window. The page itself can be
    // taller/wider than the viewport, which would otherwise push the iframe's
    // own bottom (and its scrollbar) off-screen.
    overlay.style.left = left + 'px';
    overlay.style.top = top + 'px';
    overlay.style.width = width + 'px';
    overlay.style.height = height + 'px';
  }

  // Angular finishes laying the browse page out after the click that opens the
  // overlay, so re-measure over the next few frames instead of once.
  function settle() {
    [0, 80, 250, 600, 1200].forEach(function (delay) {
      setTimeout(function () { if (open) position(); }, delay);
    });
  }

  function show() {
    if (!q('.clientArea')) return;
    if (!overlay || !overlay.isConnected) {
      if (!build()) return;
    }
    open = true;
    overlay.hidden = false;
    position();
    settle();
    load(false);
  }

  function hide() {
    open = false;
    if (overlay) overlay.hidden = true;
  }

  document.addEventListener('click', function (event) {
    var target = event.target;
    if (!target || !target.closest) return;

    if (target.closest(DISCOVER_SEL)) {
      event.preventDefault();
      event.stopPropagation();
      if (event.stopImmediatePropagation) event.stopImmediatePropagation();
      show();
      return;
    }

    if (target.closest(SOURCE_SEL)) hide();
  }, true);

  document.addEventListener('keydown', function (event) {
    if (open && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      hide();
    }
  }, true);

  window.addEventListener('resize', function () { if (open) position(); });
  window.addEventListener('hashchange', function () {
    if (location.hash.indexOf('/browsewallpapers') === -1) hide();
  });

  if (window.ResizeObserver) {
    var observer = new ResizeObserver(function () { if (open) position(); });
    observer.observe(document.documentElement);
  }

  window.__wfShowDiscover = show;
  window.__wfHideDiscover = hide;
})();
