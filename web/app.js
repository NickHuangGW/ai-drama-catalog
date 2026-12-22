// 短劇目錄 PWA：純前端，資料來自 data/ 的分片檔（見下方「資料」）；收藏與紀錄只存在本機 localStorage。
const $app = document.getElementById('app');
const PAGE = 30;

const LANG_LABEL = { 'zh-Hant': '繁中', 'zh-Hans': '簡中', zh: '中文', en: '英文', ja: '日文', ko: '韓文', other: '其他' };
const TYPE_LABEL = { series: '多集', single: '單集', compilation: '合輯（整部）' };
const LEN_FILTERS = [
  ['all', '全部'],
  ['s', '每集 3 分內', (s) => s.avgDuration <= 180],
  ['m', '3–15 分', (s) => s.avgDuration > 180 && s.avgDuration <= 900],
  ['l', '15 分以上', (s) => s.avgDuration > 900],
];
const SORTS = {
  updated: ['最近更新', (a, b) => cmp(b.updatedAt, a.updatedAt)],
  hot: ['熱門（觀看數）', (a, b) => b.views - a.views],
  eps: ['集數多', (a, b) => b.epCount - a.epCount || cmp(b.updatedAt, a.updatedAt)],
  newest: ['最新上架', (a, b) => cmp(b.publishedAt, a.publishedAt)],
};
const cmp = (a, b) => String(a ?? '').localeCompare(String(b ?? ''));

// ---------- 本機儲存 ----------
const store = {
  get(k, d) {
    try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; }
  },
  set(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch {}
  },
};
const settings = Object.assign({ showAge: false, hant: true }, store.get('settings', {}));
let favs = store.get('favs', {}); // { seriesId: addedAt }
let watched = store.get('history', {}); // { seriesId: { ep, v, at } }
const ui = Object.assign({ ai: 'all', lang: 'all', type: 'all', len: 'all', genre: 'all', sort: 'updated' }, store.get('ui', {}), { q: '' });
const saveUi = () => store.set('ui', { ...ui, q: '' });
const FILTER_KEYS = ['ai', 'lang', 'type', 'len', 'genre'];
const activeFilters = () => FILTER_KEYS.filter((k) => ui[k] !== 'all').length;
let filtersOpen = false;
let shown = PAGE;

// ---------- 資料（拆檔載入） ----------
// 1. data/top.json：首頁第一屏（幾十 KB），先顯示
// 2. data/index.json：全部劇的列表欄位，背景載入；載完才能完整篩選、排序
// 3. data/search.json：搜尋補充（完整劇名、前幾集標題），第一次搜尋時載入
// 4. data/d/<n>.json：詳情（集數列表、說明），進入劇集頁才載入
let catalog = null, byId = new Map(), t2s = {};
let indexReady = null, searchReady = null, searchLoaded = false;
const detailCache = new Map();

function decode(data) {
  const ix = Object.fromEntries(data.cols.map((c, i) => [c, i]));
  return data.rows.map((r) => {
    const ch = data.channels[r[ix.ch]] ?? ['', ''];
    const s = {
      id: r[ix.id], title: r[ix.title], titleHant: r[ix.titleHant] || r[ix.title], channel: { id: ch[0], title: ch[1] },
      thumb: r[ix.thumb] || String(r[ix.id]).replace(/^v_/, ''), lang: r[ix.lang], type: r[ix.type], ai: !!r[ix.ai],
      tags: r[ix.tags].map((i) => data.genres[i]).filter(Boolean), epCount: r[ix.epCount], duration: r[ix.duration], views: r[ix.views],
      publishedAt: r[ix.publishedAt], updatedAt: r[ix.updatedAt], ageRestricted: !!r[ix.ageRestricted],
    };
    s.avgDuration = s.epCount ? s.duration / s.epCount : s.duration;
    s.q = fold([s.title, s.titleHant, s.channel.title, s.tags.join(' ')].join(' '));
    return s;
  });
}

function setCatalog(data, partial) {
  const prev = byId;
  const series = decode(data);
  // 已載入的詳情保留下來
  for (const s of series) { const old = prev.get(s.id); if (old?.episodes) Object.assign(s, old, { q: s.q, q2: old.q2 }); }
  catalog = { ver: data.ver, generatedAt: data.generatedAt, demo: data.demo, genres: data.genres, shards: data.shards, total: data.total, partial, series };
  byId = new Map(series.map((s) => [s.id, s]));
  document.getElementById('dataBadge').hidden = !data.demo;
  document.getElementById('dataBadge').textContent = '示範資料';
}

const getJson = (url, opts) => fetch(url, opts).then((r) => { if (!r.ok) throw new Error(`${url} HTTP ${r.status}`); return r.json(); });

async function load() {
  t2s = await getJson('t2s.json').catch(() => ({}));
  const top = await getJson('data/top.json', { cache: 'no-cache' });
  setCatalog(top, true);
  indexReady = getJson(`data/index.json?v=${top.ver}`).then((full) => {
    setCatalog(full, false);
    if (searchLoaded) { searchReady = null; searchLoaded = false; if (ui.q.trim()) loadSearch(); }
    afterIndex();
  });
  indexReady.catch(() => {
    const c = document.getElementById('count');
    if (c) c.textContent = '完整目錄載入失敗，請重新整理';
  });
}

/** 完整索引載入後重繪首頁（輸入中只更新結果，不打斷打字）；其他頁面各自等待索引 */
function afterIndex() {
  if (!document.getElementById('results')) return;
  if (document.activeElement?.id === 'q') renderResults();
  else {
    const y = window.scrollY;
    renderHome();
    window.scrollTo(0, y);
  }
}

function loadSearch() {
  if (searchReady) return searchReady;
  searchReady = (indexReady ?? Promise.resolve())
    .then(() => getJson(`data/search.json?v=${catalog.ver}`))
    .then((d) => {
      if (d.ver !== catalog.ver || d.q.length !== catalog.series.length) return; // 版本不同：只用索引搜尋
      catalog.series.forEach((s, i) => (s.q2 = d.q[i]));
      searchLoaded = true;
      if (document.getElementById('results')) renderResults();
    })
    .catch(() => {});
  return searchReady;
}

function shardOf(id, n) {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return h % n;
}

async function loadDetail(s) {
  if (s.episodes) return s;
  const n = shardOf(s.id, catalog.shards);
  const key = `${catalog.ver}/${n}`;
  if (!detailCache.has(key)) detailCache.set(key, getJson(`data/d/${n}.json?v=${catalog.ver}`).catch((e) => { detailCache.delete(key); throw e; }));
  const shard = await detailCache.get(key);
  const d = shard.series[s.id];
  if (!d) throw new Error('找不到詳情');
  // 索引裡的劇名可能截短：換成詳情裡的完整劇名（繁體與原文相同時一起換）
  const sameHant = s.titleHant === s.title;
  Object.assign(s, { desc: '', playlistId: null, alt: [] }, d);
  if (d.title && sameHant && !d.titleHant) s.titleHant = d.title;
  for (const e of s.episodes) e.t ??= s.title;
  return s;
}

/** 與管線相同的折疊：NFKC、逐字轉簡體、小寫 */
function fold(s) {
  let out = '';
  for (const ch of String(s ?? '').normalize('NFKC')) out += t2s[ch] ?? ch;
  return out.toLowerCase().replace(/\s+/g, ' ').trim();
}

// ---------- 工具 ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const title = (s) => (settings.hant ? s.titleHant || s.title : s.title);
const thumb = (vid) => `https://i.ytimg.com/vi/${encodeURIComponent(vid)}/mqdefault.jpg`;
const ytUrl = (s, ep) => `https://www.youtube.com/watch?v=${encodeURIComponent(ep.v)}${s.playlistId ? `&list=${encodeURIComponent(s.playlistId)}` : ''}`;
const fmtNum = (n) => (n >= 1e8 ? `${(n / 1e8).toFixed(1)} 億` : n >= 1e4 ? `${(n / 1e4).toFixed(1)} 萬` : String(n));
const fmtDur = (sec) => {
  if (!sec) return '';
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('zh-TW', { year: 'numeric', month: 'numeric', day: 'numeric' }) : '');
const visible = (s) => settings.showAge || !s.ageRestricted;

function epLabel(s, e, i) {
  if (s.type === 'compilation') return '全集';
  return `第 ${e.n ?? i + 1} 集`;
}

// ---------- 卡片 ----------
function card(s) {
  const h = watched[s.id];
  const tags = [
    s.ai ? '<span class="tag ai">AI</span>' : '',
    `<span class="tag">${esc(LANG_LABEL[s.lang] ?? s.lang)}</span>`,
    ...s.tags.slice(0, 3).map((t) => `<span class="tag">${esc(t)}</span>`),
    s.ageRestricted ? '<span class="tag warn">年齡限制</span>' : '',
  ].join('');
  const metaBits = [
    s.type === 'compilation' ? `合輯 ${fmtDur(s.duration)}` : `${s.epCount} 集`,
    s.views ? `${fmtNum(s.views)} 次觀看` : '',
    fmtDate(s.updatedAt),
  ].filter(Boolean);
  return `<article class="card">
    <a href="#/s/${encodeURIComponent(s.id)}"><img class="thumb" loading="lazy" alt="" src="${thumb(s.thumb)}" onerror="this.style.visibility='hidden'"></a>
    <a class="body" href="#/s/${encodeURIComponent(s.id)}">
      <div class="title">${esc(title(s))}</div>
      <div class="meta">${esc(s.channel.title)}</div>
      <div class="meta">${esc(metaBits.join(' · '))}</div>
      ${h ? `<div class="progress">看到第 ${esc(h.ep)} 集</div>` : ''}
      <div class="tags">${tags}</div>
    </a>
    <button class="fav" data-fav="${esc(s.id)}" aria-pressed="${!!favs[s.id]}" aria-label="收藏">${favs[s.id] ? '★' : '☆'}</button>
  </article>`;
}

// ---------- 探索（首頁） ----------
function filtered() {
  const terms = fold(ui.q).split(' ').filter(Boolean);
  if (terms.length && !searchLoaded) loadSearch();
  const lenFn = LEN_FILTERS.find(([k]) => k === ui.len)?.[2];
  const list = catalog.series.filter((s) => {
    if (!visible(s)) return false;
    if (ui.ai === 'ai' && !s.ai) return false;
    if (ui.ai === 'other' && s.ai) return false;
    if (ui.lang !== 'all' && (ui.lang === 'zh-Hans' ? !['zh-Hans', 'zh'].includes(s.lang) : s.lang !== ui.lang)) return false;
    if (ui.type !== 'all' && s.type !== ui.type) return false;
    if (lenFn && !lenFn(s)) return false;
    if (ui.genre !== 'all' && !s.tags.includes(ui.genre)) return false;
    return terms.every((t) => s.q.includes(t) || (s.q2 && s.q2.includes(t)));
  });
  list.sort(SORTS[ui.sort]?.[1] ?? SORTS.updated[1]);
  if (!terms.length) return list;
  // 有關鍵字時：劇名吻合的排最前面，其次是頻道名稱，最後是集數標題或題材
  const rank = (s) => {
    const t = fold(`${s.title} ${s.titleHant}`);
    if (terms.every((x) => t.includes(x))) return 0;
    if (terms.every((x) => fold(s.channel.title).includes(x))) return 1;
    return 2;
  };
  const ranked = list.map((s, i) => [rank(s), i, s]);
  ranked.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  return ranked.map((x) => x[2]);
}

function chips(key, options) {
  return options
    .map(([v, label]) => `<button class="chip" data-k="${key}" data-v="${esc(v)}" aria-pressed="${ui[key] === v}">${esc(label)}</button>`)
    .join('');
}

function renderHome() {
  const langs = [...new Set(catalog.series.map((s) => s.lang))];
  const langOpts = [['all', '全部'], ...['zh-Hant', 'zh-Hans', 'en', 'ja', 'ko'].filter((l) => langs.includes(l) || (l === 'zh-Hans' && langs.includes('zh'))).map((l) => [l, LANG_LABEL[l]])];
  const genres = catalog.genres.filter((g) => catalog.series.some((s) => s.tags.includes(g)));
  $app.innerHTML = `
    ${catalog.demo ? '<div class="notice">目前是<b>示範資料</b>（虛構內容）。設定好 YouTube API Key 並執行每日更新後，就會換成真實目錄。</div>' : ''}
    <form class="search" role="search" id="searchForm">
      <span aria-hidden="true">⌕</span>
      <input id="q" type="search" enterkeyhint="search" placeholder="搜尋劇名、頻道、題材（簡繁皆可）" value="${esc(ui.q)}" autocomplete="off">
      <button type="button" id="clearQ" aria-label="清除" ${ui.q ? '' : 'hidden'}>✕</button>
    </form>
    <div class="filterbar">
      <button type="button" class="chip" id="toggleFilters" aria-expanded="${filtersOpen}">篩選${activeFilters() ? `（${activeFilters()}）` : ''} ${filtersOpen ? '▴' : '▾'}</button>
      <button type="button" class="chip" id="resetFilters" ${activeFilters() ? '' : 'hidden'}>清除篩選</button>
    </div>
    <div class="filters" id="filters" ${filtersOpen ? '' : 'hidden'}>
      <div class="row"><span class="row-label">製作</span>${chips('ai', [['all', '全部'], ['ai', 'AI 製作'], ['other', '未標示 AI']])}</div>
      <div class="row"><span class="row-label">語言</span>${chips('lang', langOpts)}</div>
      <div class="row"><span class="row-label">類型</span>${chips('type', [['all', '全部'], ...Object.entries(TYPE_LABEL)])}</div>
      <div class="row"><span class="row-label">長度</span>${chips('len', LEN_FILTERS.map(([k, l]) => [k, l]))}</div>
      ${genres.length ? `<div class="row"><span class="row-label">題材</span>${chips('genre', [['all', '全部'], ...genres.map((g) => [g, g])])}</div>` : ''}
    </div>
    <div class="toolbar">
      <span id="count"></span>
      <select id="sort" aria-label="排序">${Object.entries(SORTS).map(([k, [l]]) => `<option value="${k}" ${ui.sort === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
    </div>
    <div id="results"></div>`;
  renderResults();

  const q = document.getElementById('q');
  let t;
  const applyQuery = () => {
    clearTimeout(t);
    t = setTimeout(() => {
      if (q.value === ui.q) return;
      ui.q = q.value;
      shown = PAGE;
      document.getElementById('clearQ').hidden = !ui.q;
      renderResults();
    }, 120);
  };
  // 手機中文輸入法選字時，部分鍵盤只在 compositionend／change 才送出最終文字
  for (const ev of ['input', 'compositionend', 'change', 'search', 'keyup']) q.addEventListener(ev, applyQuery);
  document.getElementById('searchForm').addEventListener('submit', (e) => {
    e.preventDefault();
    ui.q = q.value;
    renderResults();
    q.blur();
    document.getElementById('count').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.getElementById('toggleFilters').addEventListener('click', () => {
    filtersOpen = !filtersOpen;
    renderHome();
  });
  document.getElementById('resetFilters').addEventListener('click', resetFilters);
  document.getElementById('clearQ').addEventListener('click', () => {
    q.value = ui.q = '';
    document.getElementById('clearQ').hidden = true;
    renderResults();
  });
  document.getElementById('sort').addEventListener('change', (e) => {
    ui.sort = e.target.value;
    shown = PAGE;
    saveUi();
    renderResults();
  });
  $app.querySelectorAll('.chip').forEach((b) =>
    b.addEventListener('click', () => {
      ui[b.dataset.k] = b.dataset.v;
      shown = PAGE;
      saveUi();
      $app.querySelectorAll(`.chip[data-k="${b.dataset.k}"]`).forEach((x) => x.setAttribute('aria-pressed', x === b));
      const n = activeFilters();
      document.getElementById('toggleFilters').textContent = `篩選${n ? `（${n}）` : ''} ▴`;
      document.getElementById('resetFilters').hidden = !n;
      renderResults();
    }),
  );
}

function renderResults() {
  const list = filtered();
  const n = activeFilters();
  document.getElementById('count').textContent = `${ui.q.trim() ? `「${ui.q.trim()}」` : ''}${list.length} 部${n ? `（套用 ${n} 個篩選）` : ''}${catalog.partial ? `（先顯示部分，完整 ${catalog.total} 部載入中…）` : ui.q.trim() && !searchLoaded ? '（搜尋資料載入中…）' : ''}`;
  const el = document.getElementById('results');
  if (!catalog.series.length && !catalog.partial) {
    el.innerHTML = '<p class="empty">目錄還沒有資料。到 GitHub repo 的 Actions 分頁手動執行一次「每日更新目錄」即可。</p>';
    return;
  }
  if (!list.length) {
    el.innerHTML = `<p class="empty">沒有符合的劇。${n ? '目前有篩選條件，<button class="chip" id="emptyReset">清除篩選再找</button>' : '試試別的關鍵字。'}</p>`;
    document.getElementById('emptyReset')?.addEventListener('click', resetFilters);
    return;
  }
  el.innerHTML = `<div class="list">${list.slice(0, shown).map(card).join('')}</div>${list.length > shown ? '<button class="more" id="more">載入更多</button>' : ''}`;
  document.getElementById('more')?.addEventListener('click', () => {
    shown += PAGE;
    renderResults();
  });
}

function resetFilters() {
  for (const k of FILTER_KEYS) ui[k] = 'all';
  shown = PAGE;
  saveUi();
  const q = document.getElementById('q')?.value ?? '';
  renderHome();
  const input = document.getElementById('q');
  input.value = ui.q = q;
  document.getElementById('clearQ').hidden = !q;
  renderResults();
}

// ---------- 劇集頁 ----------
let routeSeq = 0;
async function renderSeries(id) {
  const seq = routeSeq;
  let s = byId.get(id);
  if (!s && catalog.partial) {
    $app.innerHTML = '<p class="empty">載入中…</p>';
    await indexReady?.catch(() => {});
    if (seq !== routeSeq) return;
    s = byId.get(id);
  }
  if (s && !s.episodes) {
    if (!$app.querySelector('.hero')) $app.innerHTML = '<p class="empty">載入中…</p>';
    try { await loadDetail(s); } catch (e) {
      if (seq !== routeSeq) return;
      $app.innerHTML = `<a class="back" href="#/">‹ 返回</a><p class="empty">劇集資料載入失敗，請檢查網路後重試。<br><small>${esc(e.message)}</small></p>`;
      return;
    }
    if (seq !== routeSeq) return;
  }
  if (!s) {
    $app.innerHTML = '<a class="back" href="#/">‹ 返回</a><p class="empty">找不到這部劇，可能已經下架或從目錄移除。</p>';
    return;
  }
  const h = watched[s.id];
  const nextIdx = h ? Math.min(s.episodes.findIndex((e) => e.v === h.v) + 1, s.episodes.length - 1) : 0;
  const resume = h ? s.episodes.findIndex((e) => e.v === h.v) : -1;
  const startEp = s.episodes[Math.max(0, h ? nextIdx : 0)];
  const seen = new Set(h?.seen ?? []);
  const alts = (s.alt ?? []).map((x) => byId.get(x)).filter(Boolean);

  $app.innerHTML = `
    <a class="back" href="#/" onclick="if(history.length>1){history.back();return false}">‹ 返回</a>
    <section class="hero">
      <img class="thumb" alt="" src="${thumb(s.thumb)}" onerror="this.style.visibility='hidden'">
      <div class="info">
        <h1>${esc(title(s))}</h1>
        <div class="meta">${esc(s.channel.title)} · ${esc(LANG_LABEL[s.lang] ?? s.lang)} · ${esc(TYPE_LABEL[s.type])}</div>
        <div class="meta">${s.epCount} 集 · 共 ${fmtDur(s.duration)}${s.views ? ` · ${fmtNum(s.views)} 次觀看` : ''} · 更新於 ${fmtDate(s.updatedAt)}</div>
        <div class="tags">${s.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}${s.ageRestricted ? '<span class="tag warn">年齡限制</span>' : ''}</div>
        <div class="actions">
          <a class="btn primary" data-play="${esc(startEp.v)}" href="${ytUrl(s, startEp)}" target="_blank" rel="noopener">▶ ${h && resume >= 0 && resume < s.episodes.length - 1 ? `繼續看${epLabel(s, startEp, nextIdx)}` : h ? '重看最後一集' : `從${epLabel(s, startEp, 0)}開始`}</a>
          <button class="btn" data-fav="${esc(s.id)}" aria-pressed="${!!favs[s.id]}">${favs[s.id] ? '★ 已收藏' : '☆ 收藏'}</button>
          <a class="btn" href="https://www.youtube.com/channel/${encodeURIComponent(s.channel.id)}" target="_blank" rel="noopener">頻道</a>
        </div>
        ${s.desc ? `<div class="desc">${esc(s.desc)}</div>` : ''}
      </div>
    </section>
    ${alts.length ? `<div class="eps"><h2>其他頻道的同名作品</h2>${alts.map((a) => `<a class="ep" href="#/s/${encodeURIComponent(a.id)}"><span class="t">${esc(title(a))}</span><span class="d">${esc(a.channel.title)} · ${a.epCount} 集</span></a>`).join('')}</div>` : ''}
    <section class="eps">
      <h2>集數列表</h2>
      ${s.episodes.map((e, i) => `<a class="ep ${seen.has(e.v) ? 'seen' : ''}" data-play="${esc(e.v)}" href="${ytUrl(s, e)}" target="_blank" rel="noopener">
        <span class="n">${s.type === 'compilation' ? '全集' : esc(e.n ?? i + 1)}</span>
        <span class="t">${esc(e.t)}</span>
        <span class="d">${fmtDur(e.d)}</span>
      </a>`).join('')}
    </section>
    <p class="meta" style="margin-top:14px">影片由 YouTube 提供，點擊後在 YouTube 播放。目錄依標題自動整理，集數或分類可能有誤。</p>`;

  $app.querySelectorAll('[data-play]').forEach((a) =>
    a.addEventListener('click', () => {
      const idx = s.episodes.findIndex((e) => e.v === a.dataset.play);
      const e = s.episodes[idx];
      const prev = watched[s.id] ?? {};
      watched[s.id] = { ep: s.type === 'compilation' ? '全' : e.n ?? idx + 1, v: e.v, at: new Date().toISOString(), seen: [...new Set([...(prev.seen ?? []), e.v])].slice(-500) };
      store.set('history', watched);
      setTimeout(() => renderSeries(id), 300);
    }),
  );
}

// ---------- 收藏／紀錄 ----------
async function renderSaved(kind) {
  const isFav = kind === 'fav';
  if (catalog.partial) {
    const seq = routeSeq;
    $app.innerHTML = '<p class="empty">載入中…</p>';
    await indexReady?.catch(() => {});
    if (seq !== routeSeq) return;
  }
  const entries = Object.entries(isFav ? favs : watched)
    .sort((a, b) => cmp(isFav ? b[1] : b[1].at, isFav ? a[1] : a[1].at))
    .map(([id]) => byId.get(id))
    .filter(Boolean);
  const missing = Object.keys(isFav ? favs : watched).filter((id) => !byId.has(id)).length;
  $app.innerHTML = `
    <h2 style="margin:4px 0 12px">${isFav ? '收藏' : '觀看紀錄'}</h2>
    ${entries.length ? `<div class="list">${entries.map(card).join('')}</div>` : `<p class="empty">${isFav ? '還沒有收藏。在劇的卡片上點 ☆ 就能收藏。' : '還沒有紀錄。從劇集頁點任一集到 YouTube 觀看後，這裡會記住你看到第幾集。'}</p>`}
    ${missing ? `<p class="meta">另有 ${missing} 部已從目錄移除（可能已下架）。</p>` : ''}
    ${!isFav && entries.length ? '<button class="more" id="clearHist">清除所有觀看紀錄</button>' : ''}`;
  document.getElementById('clearHist')?.addEventListener('click', () => {
    if (!confirm('確定要清除所有觀看紀錄嗎？')) return;
    watched = {};
    store.set('history', watched);
    renderSaved('history');
  });
}

// ---------- 設定 ----------
async function renderSettings() {
  let meta = null;
  try { meta = await fetch('data/meta.json', { cache: 'no-cache' }).then((r) => r.json()); } catch {}
  $app.innerHTML = `
    <h2 style="margin:4px 0 12px">設定</h2>
    <section class="panel">
      <h2>加到主畫面</h2>
      ${installHtml()}
    </section>
    <section class="panel">
      <h2>顯示</h2>
      <label class="setting"><span>顯示年齡限制內容<small>預設隱藏 YouTube 標為年齡限制的影片</small></span><input type="checkbox" id="showAge" ${settings.showAge ? 'checked' : ''}></label>
      <label class="setting"><span>劇名以繁體顯示<small>原標題為簡體時自動轉繁體</small></span><input type="checkbox" id="hant" ${settings.hant ? 'checked' : ''}></label>
    </section>
    <section class="panel">
      <h2>資料</h2>
      <p>目錄更新時間：${esc(catalog.generatedAt ? new Date(catalog.generatedAt).toLocaleString('zh-TW') : '未知')}<br>
      共 ${catalog.total} 部劇${catalog.partial ? '' : `、${catalog.series.reduce((n, s) => n + s.epCount, 0)} 集`}${catalog.demo ? '（示範資料）' : ''}
      ${meta?.quotaUsed != null ? `<br>上次更新使用 API 配額：${meta.quotaUsed} units` : ''}</p>
      <p>收藏 ${Object.keys(favs).length} 部、紀錄 ${Object.keys(watched).length} 部，只存在這支手機的瀏覽器裡。</p>
    </section>
    <section class="panel">
      <h2>關於</h2>
      <p>本目錄透過 YouTube API Services 取得公開影片資訊，只保存標題、縮圖網址與連結，不下載或轉載影片，影片一律在 YouTube 播放。
      使用本目錄即表示同意 <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener">YouTube 服務條款</a>；資料處理請參考 <a href="https://policies.google.com/privacy" target="_blank" rel="noopener">Google 隱私權政策</a>。
      本目錄是個人整理，與 YouTube 無關。是否為短劇、是否為 AI 製作，都是依標題與頻道自動判斷，可能有誤。</p>
    </section>`;
  document.getElementById('installBtn')?.addEventListener('click', doInstall);
  document.getElementById('showAge').addEventListener('change', (e) => ((settings.showAge = e.target.checked), store.set('settings', settings)));
  document.getElementById('hant').addEventListener('change', (e) => ((settings.hant = e.target.checked), store.set('settings', settings)));
}

// ---------- 加到主畫面 ----------
// Chrome 的自動安裝提示由瀏覽器自己決定要不要跳（被關掉一次後會很久不再出現），
// 所以另外提供按鈕：有 beforeinstallprompt 就直接叫出安裝視窗，否則顯示手動步驟。
let installEvt = null;
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvt = e;
  if (!store.get('drama:installHidden', false) && !isStandalone()) showInstallBar();
  if (location.hash === '#/settings') renderSettings();
});
window.addEventListener('appinstalled', () => {
  installEvt = null;
  document.getElementById('installBar')?.remove();
});
function showInstallBar() {
  if (document.getElementById('installBar')) return;
  const bar = document.createElement('div');
  bar.id = 'installBar';
  bar.className = 'install-bar';
  bar.innerHTML = '<span>把「短劇目錄」加到主畫面，像 App 一樣開啟</span><button class="btn" id="installBarBtn">安裝</button><button class="install-x" id="installBarX" aria-label="不要再顯示">✕</button>';
  document.body.appendChild(bar);
  bar.querySelector('#installBarBtn').addEventListener('click', doInstall);
  bar.querySelector('#installBarX').addEventListener('click', () => {
    store.set('drama:installHidden', true);
    bar.remove();
  });
}
async function doInstall() {
  if (!installEvt) {
    alert(isIOS() ? '請用 Safari 開啟本頁，點下方「分享」→「加入主畫面」。' : '請點 Chrome 右上角「⋮」→「加到主畫面」或「安裝應用程式」。');
    return;
  }
  installEvt.prompt();
  await installEvt.userChoice.catch(() => {});
  installEvt = null;
  document.getElementById('installBar')?.remove();
  if (location.hash === '#/settings') renderSettings();
}
function installHtml() {
  if (isStandalone()) return '<p>目前已經是從主畫面開啟的 App。</p>';
  const how = isIOS()
    ? 'iPhone／iPad：用 Safari 開啟本頁，點下方「分享」→「加入主畫面」。'
    : 'Android：點 Chrome 右上角「⋮」→「加到主畫面」或「安裝應用程式」。';
  return `<p>${how}</p><button class="btn" id="installBtn">安裝到主畫面</button>`;
}

// ---------- 收藏按鈕（事件委派） ----------
$app.addEventListener('click', (e) => {
  const b = e.target.closest('[data-fav]');
  if (!b) return;
  e.preventDefault();
  const id = b.dataset.fav;
  if (favs[id]) delete favs[id];
  else favs[id] = new Date().toISOString();
  store.set('favs', favs);
  const on = !!favs[id];
  b.setAttribute('aria-pressed', on);
  b.textContent = b.classList.contains('btn') ? (on ? '★ 已收藏' : '☆ 收藏') : on ? '★' : '☆';
});

// ---------- 路由 ----------
function route() {
  if (!catalog) return;
  routeSeq++;
  const h = location.hash.replace(/^#/, '') || '/';
  let tab = 'home';
  if (h.startsWith('/s/')) renderSeries(decodeURIComponent(h.slice(3)));
  else if (h === '/fav') (tab = 'fav'), renderSaved('fav');
  else if (h === '/history') (tab = 'history'), renderSaved('history');
  else if (h === '/settings') (tab = 'settings'), renderSettings();
  else renderHome();
  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab && !h.startsWith('/s/')));
  if (!h.startsWith('/') || h === '/' || h.startsWith('/s/')) window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);

load()
  .then(route)
  .catch((e) => {
    $app.innerHTML = `<p class="empty">目錄資料載入失敗，請檢查網路後重新整理。<br><small>${esc(e.message)}</small></p>`;
  });

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// ---------- 切換目錄選單：點選單外面就收起來 ----------
document.addEventListener('click', (e) => {
  const d = document.getElementById('siteSwitch');
  if (d?.open && !d.contains(e.target)) d.open = false;
});
