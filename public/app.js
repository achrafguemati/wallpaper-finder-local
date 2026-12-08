(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);

  const els = {
    form: $('#search'),
    q: $('#q'),
    source: $('#source'),
    quality: $('#quality'),
    go: $('#go'),
    goText: $('#goText'),
    grid: $('#grid'),
    empty: $('#empty'),
    resultCount: $('#resultCount'),
    searchNote: $('#searchNote'),
    statText: $('#statText'),
    engineDot: $('#engineDot'),
    savedbar: $('#savedbar'),
    savedName: $('#savedName'),
    savedMeta: $('#savedMeta'),
    reveal: $('#reveal'),
    reload: $('#reload'),
    use: $('#useWallpaper'),
    toast: $('#toast'),
    openFolder: $('#openFolder'),
    topics: $('#topics'),
    refreshTopics: $('#refreshTopics'),
  };

  const state = {
    results: [],
    busy: false,
    lastPath: '',
    lastType: '',
    topic: 'trending',
    mode: 'discover',
  };

  const embedded = new URLSearchParams(location.search).get('embedded') === '1';

  if (embedded) {
    document.body.classList.add('embedded');
    document.documentElement.classList.add('embedded');
    els.reload.textContent = 'Reload Wallpaper Engine';
    els.q.placeholder = 'Search free wallpapers';
  }

  const esc = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  async function api(path, body) {
    const res = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Request failed (HTTP ${res.status})`);
    }
    return data;
  }

  let toastTimer;
  function toast(message, bad = false) {
    els.toast.textContent = message;
    els.toast.classList.toggle('bad', bad);
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 4200);
  }

  function qualityLabel() {
    return els.quality.value === '1080p' ? 'HD' : '4K';
  }

  function setBusy(on) {
    state.busy = on;
    els.go.disabled = on;
    els.grid.setAttribute('aria-busy', String(on));
    if (on) els.searchNote.textContent = '';
  }

  // ------------------------------------------------------------ status

  async function refreshStatus() {
    try {
      const s = await api('/api/status');
      els.engineDot.classList.toggle('on', !!s.engineRunning);
      els.statText.textContent = `${s.videos} videos · ${s.scenes || 0} scenes · ${s.engineRunning ? 'engine running' : 'engine closed'}`;
      els.statText.title = s.myprojects;
    } catch {
      els.statText.textContent = 'server offline';
    }
  }

  // ------------------------------------------------------------ rendering

  function skeleton(count = 12) {
    els.grid.innerHTML = Array.from({ length: count }, () => `
      <div class="skeleton" aria-hidden="true">
        <div class="sk-shot"></div>
        <div class="sk-line"></div>
        <div class="sk-line short"></div>
      </div>`).join('');
    els.empty.hidden = true;
  }

  function card(item, index) {
    const source = item.source === 'desktophut' ? 'desktophut' : 'motionbgs';
    const thumb = item.thumb
      ? `<img src="/api/thumb?u=${encodeURIComponent(item.thumb)}" alt="" loading="lazy" decoding="async"
             onerror="this.closest('.shot').classList.add('noimg'); this.remove();">`
      : '';

    if (embedded) {
      return `
        <article class="card native" style="animation-delay:${Math.min(index * 25, 300)}ms">
          <div class="shot${thumb ? '' : ' noimg'}">
            ${thumb}
            <span class="badge src-${source}">${source}</span>
            <span class="saved-check" aria-hidden="true">&#10003;</span>
            <div class="actions">
              <button type="button" class="dl"
                data-source="${esc(source)}"
                data-page="${esc(item.page)}"
                data-title="${esc(item.title)}"
                aria-label="Download ${esc(item.title)}">Download ${qualityLabel()}</button>
            </div>
            <div class="caption"><span class="caption-text">${esc(item.title)}</span></div>
          </div>
        </article>`;
    }

    return `
      <article class="card" style="animation-delay:${Math.min(index * 25, 300)}ms">
        <div class="shot${thumb ? '' : ' noimg'}">
          ${thumb}
          <div class="badges">
            <span class="badge src-${source}">${source}</span>
            <span class="badge badge-quality">${qualityLabel()}</span>
          </div>
          <div class="actions">
            <button type="button" class="dl"
              data-source="${esc(source)}"
              data-page="${esc(item.page)}"
              data-title="${esc(item.title)}">Download ${qualityLabel()}</button>
          </div>
        </div>
        <div class="card-body">
          <h3>${esc(item.title)}</h3>
          <div class="card-foot">
            <a href="${esc(item.page)}" target="_blank" rel="noopener noreferrer">source page ↗</a>
            <span class="state"></span>
          </div>
        </div>
      </article>`;
  }

  function renderResults(items, errors = [], context = '', unit = 'wallpapers') {
    state.results = items;
    els.grid.setAttribute('aria-busy', 'false');
    els.grid.innerHTML = items.map(card).join('');
    els.resultCount.textContent = `${context} · ${items.length} ${unit}`;

    if (!items.length) {
      els.empty.hidden = false;
      els.empty.querySelector('h2').textContent = state.mode === 'discover' ? 'Nothing here yet.' : 'Nothing found.';
      els.empty.querySelector('p').textContent = state.mode === 'discover'
        ? 'The source sites did not return anything. Hit refresh, or search for something specific.'
        : 'Try a shorter word, switch source, or pick a discover topic above.';
    } else {
      els.empty.hidden = true;
    }

    els.searchNote.textContent = errors.length ? errors.join(' | ') : '';
  }

  // ------------------------------------------------------------ discover

  function setActiveTopic(topic) {
    state.topic = topic;
    els.topics.querySelectorAll('button').forEach((button) => {
      const on = button.dataset.topic === topic;
      button.classList.toggle('active', on);
      button.setAttribute('aria-pressed', String(on));
    });
  }

  async function discover(topic, fresh = false) {
    if (state.busy) return;
    state.mode = 'discover';
    setActiveTopic(topic);

    const label = topic === 'trending' ? 'Trending' : topic.charAt(0).toUpperCase() + topic.slice(1);
    setBusy(true);
    els.grid.setAttribute('aria-busy', 'true');
    skeleton(12);
    els.resultCount.textContent = `Loading ${label.toLowerCase()}…`;

    try {
      const query = `/api/discover?topic=${encodeURIComponent(topic)}${fresh ? '&refresh=1' : ''}`;
      const data = await api(query);
      renderResults(data.results || [], data.errors || [], label, 'wallpapers');
    } catch (err) {
      renderResults([], [err.message], label, 'wallpapers');
      toast(err.message, true);
    } finally {
      setBusy(false);
    }
  }

  // ------------------------------------------------------------ search

  async function search() {
    const query = els.q.value.trim();
    if (!query) {
      els.q.focus();
      return;
    }
    if (state.busy) return;

    state.mode = 'search';
    setActiveTopic(null);
    setBusy(true);
    els.goText.textContent = 'Searching…';
    els.grid.setAttribute('aria-busy', 'true');
    skeleton(8);
    els.resultCount.textContent = 'Searching…';

    try {
      const data = await api('/api/search', { q: query, source: els.source.value });
      renderResults(data.results || [], data.errors || [], `“${query}”`, 'results');
    } catch (err) {
      renderResults([], [err.message], `“${query}”`, 'results');
      toast(err.message, true);
    } finally {
      setBusy(false);
      els.goText.textContent = 'Search';
    }
  }

  // ------------------------------------------------------------ download

  async function download(button) {
    if (button.disabled) return;
    const { source, page, title } = button.dataset;

    const original = button.textContent;
    button.disabled = true;
    button.classList.add('busy');
    button.textContent = 'Downloading…';

    try {
      const data = await api('/api/download', {
        source,
        page,
        title,
        quality: els.quality.value,
      });

      button.classList.remove('busy');
      button.classList.add('done');
      button.textContent = data.existing ? 'Already saved ✓' : 'Saved ✓';
      const savedCard = button.closest('.card');
      savedCard.classList.add('saved');
      const stateEl = savedCard.querySelector('.state');
      if (stateEl) stateEl.textContent = `${data.mb} MB · ${data.type === 'scene' ? 'scene' : 'video'}`;

      state.lastPath = data.path;
      state.lastType = data.type || 'video';
      els.savedName.textContent = data.name;
      els.savedMeta.textContent = `${data.mb} MB · ${data.type === 'scene' ? 'scene project' : 'video'} · ${data.existing ? 'already in myprojects' : 'added to projects\\myprojects'}`;
      els.savedbar.hidden = false;
      els.use.hidden = false;
      els.use.disabled = false;
      els.use.textContent = 'Use wallpaper';

      toast(data.existing
        ? `${data.name} is already in your library — click Use wallpaper to apply it.`
        : `${data.name} installed — click Use wallpaper to apply it.`);
      refreshStatus();
    } catch (err) {
      button.disabled = false;
      button.classList.remove('busy');
      button.textContent = original;
      toast(err.message, true);
    }
  }

  // ------------------------------------------------------------ events

  els.form.addEventListener('submit', (event) => {
    event.preventDefault();
    search();
  });

  els.grid.addEventListener('click', (event) => {
    const button = event.target.closest('.dl');
    if (button) download(button);
  });

  els.quality.addEventListener('change', () => {
    document.querySelectorAll('.card').forEach((card) => {
      const badge = card.querySelector('.badges .badge-quality');
      if (badge) badge.textContent = qualityLabel();
      const button = card.querySelector('.dl');
      if (button && !button.disabled) button.textContent = `Download ${qualityLabel()}`;
    });
  });

  els.topics.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-topic]');
    if (button) discover(button.dataset.topic);
  });

  els.refreshTopics.addEventListener('click', () => discover(state.topic, true));

  els.reveal.addEventListener('click', async () => {
    try {
      await api('/api/reveal', { path: state.lastPath });
    } catch (err) {
      toast(err.message, true);
    }
  });

  els.use.addEventListener('click', async () => {
    if (!state.lastPath || els.use.disabled) return;
    els.use.disabled = true;
    els.use.textContent = 'Applying…';
    try {
      await api('/api/use', { path: state.lastPath });
      els.use.textContent = 'Applied ✓';
      toast(`${els.savedName.textContent} is now your desktop wallpaper.`);
    } catch (err) {
      els.use.disabled = false;
      els.use.textContent = 'Use wallpaper';
      toast(err.message, true);
    }
  });

  els.openFolder.addEventListener('click', async () => {
    try {
      await api('/api/reveal', { path: state.lastPath });
    } catch (err) {
      toast(err.message, true);
    }
  });

  els.reload.addEventListener('click', async () => {
    els.reload.disabled = true;
    const label = els.reload.textContent;
    els.reload.textContent = 'Reloading…';
    try {
      const data = await api('/api/reload', {});
      toast(data.launched
        ? 'Wallpaper Engine restarted. Open Installed — your new wallpaper is there.'
        : 'Wallpaper Engine was closed but could not be started again.');
      setTimeout(refreshStatus, 1200);
    } catch (err) {
      toast(err.message, true);
    } finally {
      els.reload.disabled = false;
      els.reload.textContent = label;
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === '/' && document.activeElement !== els.q) {
      event.preventDefault();
      els.q.focus();
      els.q.select();
    }
  });

  refreshStatus();
  discover('trending');
})();
