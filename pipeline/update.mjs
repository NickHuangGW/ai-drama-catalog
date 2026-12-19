// 每日更新：搜尋新內容 → 追蹤頻道 → 播放清單 → 影片細節 → 30 天刷新 → 修剪。
import { YouTube, QuotaExceeded, rssVideoIds } from './youtube.mjs';
import { classifyAll } from './assemble.mjs';
import { isDramaPlaylist } from './classify.mjs';
import { fold } from './text.mjs';
import { NON_DRAMA_RE, AI_RE, RULES_VERSION } from './classify.mjs';

const DAY = 86400000;

export function emptyState() {
  return { version: 1, lastRun: null, channels: {}, playlists: {}, videos: {}, skipped: {} };
}

const iso = (t) => new Date(t).toISOString();
const olderThan = (when, days, now) => !when || now - Date.parse(when) > days * DAY;

/**
 * 更新 state（就地修改）。回傳本次的日誌摘要。
 * deps: { yt: YouTube, fetchImpl, now: number, log }
 */
export async function update(state, config, { yt, fetchImpl = globalThis.fetch, now = Date.now(), log = console.log }) {
  const summary = { backfillPages: 0, searched: 0, newVideos: 0, newChannels: 0, tracked: 0, playlistsFetched: 0, refreshed: 0, removed: 0, rssErrors: 0, stoppedByQuota: false };
  const pendingVideos = new Set();
  const nowIso = iso(now);

  const addVideoIds = (ids) => {
    for (const id of ids) if (!state.videos[id] && !state.skipped?.[id]) pendingVideos.add(id);
  };

  async function fetchPendingVideos() {
    const ids = [...pendingVideos];
    pendingVideos.clear();
    if (!ids.length) return;
    const vids = await yt.videos(ids);
    for (const v of vids) {
      state.videos[v.id] = { ...v, fetchedAt: nowIso };
      summary.newVideos++;
    }
  }

  async function fetchMissingChannels() {
    const known = new Set(Object.keys(state.channels));
    const missing = [...new Set(Object.values(state.videos).map((v) => v.channelId))].filter((id) => id && !known.has(id));
    const capped = missing.slice(0, config.maxNewChannelsPerRun ?? 400);
    if (!capped.length) return;
    for (const c of await yt.channels(capped)) {
      state.channels[c.id] = { ...c, tracked: false, fetchedAt: nowIso };
      summary.newChannels++;
    }
  }

  try {
    // 0. 種子頻道一律追蹤（可填頻道 ID「UC…」或代號「@…」；代號查一次後記住對應的 ID）
    // 規則改變：之前被排除的影片可能現在要收錄 → 清空排除清單並重新回填頻道
    if (state.rulesVersion !== RULES_VERSION) {
      state.skipped = {};
      for (const c of Object.values(state.channels)) { delete c.backfillDone; delete c.backfillToken; }
      state.rulesVersion = RULES_VERSION;
    }
    state.handles ??= {};
    for (const seed of config.seedChannels ?? []) {
      const sd = typeof seed === 'string' ? { id: seed } : seed;
      let id = sd.id;
      if (!id && sd.handle) {
        id = state.handles[sd.handle.toLowerCase()];
        if (!id) {
          const c = await yt.channelByHandle(sd.handle);
          if (!c) { log(`找不到頻道 ${sd.handle}`); continue; }
          state.handles[sd.handle.toLowerCase()] = id = c.id;
          state.channels[c.id] ??= { ...c, tracked: false, fetchedAt: nowIso };
        }
      }
      if (!id) continue;
      if (!state.channels[id]) {
        const [c] = await yt.channels([id]);
        if (!c) continue;
        state.channels[id] = { ...c, tracked: false, fetchedAt: nowIso };
      }
      Object.assign(state.channels[id], { tracked: true, seed: true, seedAi: sd.seedAi === true });
    }

    // 1. 關鍵字搜尋（最花配額：每次 100 units）
    //    每日：依上傳時間找新片；每 deepSearchEveryDays 天：依觀看數往前翻幾頁，挖出較舊的熱門作品與新頻道
    const firstRun = !state.lastRun;
    const deep = firstRun || olderThan(state.lastDeepSearch, config.deepSearchEveryDays ?? 7, now);
    const since = firstRun
      ? iso(now - (config.firstRunLookbackDays ?? 90) * DAY)
      : iso(Date.parse(state.lastRun) - (config.searchOverlapDays ?? 1) * DAY);
    const kws = (config.keywords ?? []).filter((k) => k.enabled !== false).slice(0, config.maxSearchCalls ?? 10);
    const plans = kws.map((k) => ({ k, order: 'date', publishedAfter: firstRun ? since : since, pages: 1 }));
    if (deep) {
      for (const k of kws.slice(0, config.deepSearchKeywords ?? 8)) {
        plans.push({ k, order: 'viewCount', publishedAfter: iso(now - (config.deepSearchLookbackDays ?? 365) * DAY), pages: config.deepSearchPages ?? 2 });
      }
      state.lastDeepSearch = nowIso;
    }
    for (const pl of plans) {
      let token;
      for (let page = 0; page < pl.pages; page++) {
        if (!yt.quota.canSpend('search')) break;
        const items = await yt.searchVideos({ q: pl.k.q, order: pl.order, publishedAfter: pl.publishedAfter, relevanceLanguage: pl.k.relevanceLanguage, pageToken: token });
        summary.searched++;
        addVideoIds(items.map((i) => i.videoId));
        token = items.nextPageToken;
        if (!token) break;
      }
    }
    await fetchPendingVideos();
    await fetchMissingChannels();

    // 2. 決定要追蹤哪些頻道：已收錄 ≥ promoteMinVideos 支 AI 劇
    const cls = classifyAll(state, config);
    const incCount = {};
    for (const v of Object.values(state.videos)) if (cls[v.id]?.include) incCount[v.channelId] = (incCount[v.channelId] ?? 0) + 1;
    const trackedNow = Object.values(state.channels).filter((c) => c.tracked).length;
    let slots = Math.min((config.maxTrackedChannels ?? 150) - trackedNow, config.maxNewTrackedPerRun ?? 80);
    const candidates = Object.entries(incCount)
      .filter(([id, n]) => n >= (config.promoteMinVideos ?? 2) && state.channels[id] && !state.channels[id].tracked && !(config.blockedChannels ?? []).includes(id))
      .sort((a, b) => b[1] - a[1]);
    const newlyTracked = [];
    for (const [id] of candidates) {
      if (slots-- <= 0) break;
      state.channels[id].tracked = true;
      newlyTracked.push(id);
    }

    // 3. 回填：追蹤中的頻道逐日往回抓上傳清單（每頁 50 支、1 unit），直到抓完
    let backfillPages = 0;
    const maxBackfill = config.backfillPagesPerRun ?? 80;
    const perChannel = config.backfillPagesPerChannel ?? 4;
    const needBackfill = Object.values(state.channels)
      .filter((c) => c.tracked && c.uploads && !c.backfillDone)
      // 指定頻道（seed）優先，其次是新追蹤的頻道
      .sort((a, b) => (b.seed ? 2 : newlyTracked.includes(b.id) ? 1 : 0) - (a.seed ? 2 : newlyTracked.includes(a.id) ? 1 : 0));
    for (const ch of needBackfill) {
      const limit = ch.seed ? (config.backfillPagesPerSeed ?? 20) : perChannel;
      for (let i = 0; i < limit && backfillPages < maxBackfill + (ch.seed ? limit : 0); i++) {
        if (!yt.quota.canSpend('playlistItems')) break;
        const { ids, next } = await yt.playlistPage(ch.uploads, ch.backfillToken ?? undefined);
        backfillPages++;
        addVideoIds(ids);
        ch.backfillToken = next;
        if (!next) { ch.backfillDone = true; break; }
      }
      if (pendingVideos.size >= 2000) await fetchPendingVideos();
    }
    summary.backfillPages = backfillPages;

    // 4. 已追蹤的頻道：RSS 偵測新片（免配額）
    const tracked = Object.values(state.channels).filter((c) => c.tracked);
    summary.tracked = tracked.length;
    for (const ch of tracked) {
      if (newlyTracked.includes(ch.id)) continue;
      try {
        addVideoIds(await rssVideoIds(ch.id, fetchImpl));
      } catch (e) {
        summary.rssErrors++;
      }
    }
    await fetchPendingVideos();

    // 5. 播放清單：頻道清單每 playlistRefreshDays 天看一次；清單內容只在新增或集數變動時重抓
    let plFetches = 0;
    for (const ch of tracked) {
      if (!olderThan(ch.playlistsCheckedAt, config.playlistRefreshDays ?? 3, now)) continue;
      if (!yt.quota.canSpend('playlists')) break;
      const pls = await yt.channelPlaylists(ch.id, 4);
      ch.playlistsCheckedAt = nowIso;
      for (const pl of pls) {
        const prev = state.playlists[pl.id];
        const t = fold(pl.title);
        const worth = pl.itemCount >= 2 && !NON_DRAMA_RE.test(t);
        if (!worth) {
          delete state.playlists[pl.id];
          continue;
        }
        if (prev && prev.itemCount === pl.itemCount && prev.items.length) {
          prev.title = pl.title;
          continue;
        }
        if (plFetches >= (config.maxPlaylistFetches ?? 80) || !yt.quota.canSpend('playlistItems')) continue;
        const items = await yt.playlistVideoIds(pl.id, 10);
        plFetches++;
        state.playlists[pl.id] = { ...pl, items, fetchedAt: nowIso };
        addVideoIds(items);
      }
    }
    summary.playlistsFetched = plFetches;
    await fetchPendingVideos();
    await fetchMissingChannels();

    // 6. 30 天刷新：開發者政策要求定期重新取得或刪除 API 資料
    const stale = Object.values(state.videos)
      .filter((v) => olderThan(v.fetchedAt, config.refreshAfterDays ?? 25, now))
      .sort((a, b) => String(a.fetchedAt).localeCompare(String(b.fetchedAt)))
      .slice(0, (config.maxRefreshVideoCalls ?? 40) * 50)
      .map((v) => v.id);
    if (stale.length) {
      const got = new Map((await yt.videos(stale)).map((v) => [v.id, v]));
      for (const id of stale) {
        if (got.has(id)) {
          state.videos[id] = { ...got.get(id), fetchedAt: nowIso };
          summary.refreshed++;
        } else {
          delete state.videos[id]; // 已刪除或轉為私人
          summary.removed++;
        }
      }
    }
    const staleCh = Object.values(state.channels).filter((c) => olderThan(c.fetchedAt, config.refreshAfterDays ?? 25, now)).map((c) => c.id);
    if (staleCh.length) {
      const got = new Map((await yt.channels(staleCh)).map((c) => [c.id, c]));
      for (const id of staleCh) {
        if (got.has(id)) Object.assign(state.channels[id], got.get(id), { fetchedAt: nowIso });
        else delete state.channels[id];
      }
    }
  } catch (e) {
    if (e instanceof QuotaExceeded) {
      summary.stoppedByQuota = true;
      log(`⚠️ ${e.message}，已取得的資料仍會輸出。`);
    } else throw e;
  }

  prune(state, config);
  state.lastRun = nowIso;
  return summary;
}

/** 刪掉不需要保留的資料，控制 state 大小 */
export function prune(state, config) {
  const cls = classifyAll(state, config);
  const keepPlaylistVideo = new Set();
  for (const pl of Object.values(state.playlists)) {
    const known = pl.items.filter((id) => state.videos[id]);
    const included = known.filter((id) => cls[id]?.include).length;
    if (isDramaPlaylist(pl, state.channels[pl.channelId], { known: known.length, included })) known.forEach((id) => keepPlaylistVideo.add(id));
  }
  for (const v of Object.values(state.videos)) {
    const ch = state.channels[v.channelId];
    if (cls[v.id]?.include || keepPlaylistVideo.has(v.id)) continue;
    if (ch) {
      ch.stats ??= { n: 0, ai: 0 };
      ch.stats.n++;
      if (AI_RE.test(fold(v.title))) ch.stats.ai++;
    }
    state.skipped ??= {};
    state.skipped[v.id] = 1; // 只記 id，之後搜尋／RSS／回填遇到就不再查詢
    delete state.videos[v.id];
  }
  // skipped 只保留最近 200,000 筆，避免無限長大
  const sk = Object.keys(state.skipped ?? {});
  if (sk.length > 200000) for (const id of sk.slice(0, sk.length - 200000)) delete state.skipped[id];
  const usedCh = new Set(Object.values(state.videos).map((v) => v.channelId));
  for (const c of Object.values(state.channels)) if (!c.tracked && !usedCh.has(c.id)) delete state.channels[c.id];
  for (const pl of Object.values(state.playlists)) if (!state.channels[pl.channelId]?.tracked) delete state.playlists[pl.id];
}
