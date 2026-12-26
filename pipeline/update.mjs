// 每日更新。額度分工：
//   追新片：所有追蹤中的頻道用官方 RSS（免額度）；RSS 只有最近 15 支，若 15 支全是新的才用上傳清單往回補
//   找新頻道：少量關鍵字搜尋（search.list 100 units），上限為當日額度的 searchBudgetShare
//   補舊片：上傳清單 playlistItems.list（1 unit／50 支）
//   補資料：videos.list 一次 50 支（1 unit）
//   暫時性錯誤：每個呼叫會重試（見 retry.mjs）；仍失敗就略過那一筆，連續失敗則提早結束，兩者都保留已抓到的進度，下次接著補
//   預算保護：記錄每個太平洋時間日已用多少；每一步都先保留 reserveUnits，不足就略過該步，不讓更新失敗
import { QuotaExceeded, rssVideoIds, COSTS, isGone } from './youtube.mjs';
import { Retrier, ServiceDown, isTemporary } from './retry.mjs';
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

/** YouTube 配額以太平洋時間午夜重置：回傳 YYYY-MM-DD */
export function pacificDay(now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date(now));
}

/** 本次可用額度＝每日預算 − 今天（太平洋時間）已用；--budget 只能再往下調 */
export function budgetForRun(state, config, now, override) {
  const day = pacificDay(now);
  const usedToday = state.quotaDay?.day === day ? state.quotaDay.used : 0;
  const daily = config.quotaBudget ?? 8000;
  const cap = override != null && Number.isFinite(Number(override)) ? Math.min(Number(override), daily) : daily;
  return { budget: Math.max(0, cap - usedToday), usedToday, day };
}

async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

/**
 * 更新 state（就地修改）。回傳本次的日誌摘要。
 * deps: { yt, fetchImpl, now, log, channelList: [{id?|handle?, title}] }
 */
export async function update(state, config, { yt, fetchImpl = globalThis.fetch, now = Date.now(), log = console.log, channelList = [] }) {
  const summary = {
    rssChecked: 0, apiSkipped: 0, rssNew: 0, rssErrors: 0, catchUpPages: 0, searched: 0, backfillPages: 0,
    newVideos: 0, newChannels: 0, newlyTracked: 0, tracked: 0, listed: 0, playlistsFetched: 0,
    refreshed: 0, removed: 0, skippedSteps: [], stoppedByQuota: false,
    retries: 0, temporaryErrors: 0, stoppedByOutage: false, pendingVideos: 0,
  };
  const q = yt.quota;
  const reserve = config.reserveUnits ?? 300;
  // 扣掉某次呼叫後仍保有保留額度才花
  const afford = (method, n = 1) => q.remaining - COSTS[method] * n >= reserve;
  const seenThisRun = new Set();
  const nowIso = iso(now);
  const known = (id) => state.videos[id] || state.skipped?.[id];
  // 上次看到但還沒取得資料的影片，這次先補（上傳清單的翻頁進度已往前，不記下來就再也不會遇到）
  const pendingVideos = new Set((state.pending ?? []).filter((id) => !known(id)));
  // 重試後仍失敗：記一筆並略過；不是暫時性錯誤就照樣丟出
  const skipTemporary = (e) => {
    if (!isTemporary(e)) throw e;
    summary.temporaryErrors++;
    log(`  略過（下次再補）：${e.message}`);
  };

  const addVideoIds = (ids) => {
    let added = 0;
    for (const id of ids) {
      if (!known(id) && !pendingVideos.has(id)) { pendingVideos.add(id); added++; }
      seenThisRun.add(id);
    }
    return added;
  };

  async function fetchPendingVideos() {
    const ids = [...pendingVideos];
    if (!ids.length) return;
    // 額度不夠時只補得起的部分，其餘留到下次
    const affordable = Math.max(0, Math.floor((q.remaining - Math.floor(reserve / 3)) / COSTS.videos)) * 50;
    const take = ids.slice(0, affordable);
    if (take.length < ids.length) summary.skippedSteps.push(`videos:${ids.length - take.length}`);
    if (!take.length) return;
    const step = q.step;
    q.step = 'videos';
    // 每 50 支存一次，中途出錯也不會丟掉已取得的
    for (let i = 0; i < take.length; i += 50) {
      const batch = take.slice(i, i + 50);
      let vids;
      try { vids = await yt.videos(batch); } catch (e) { skipTemporary(e); continue; }
      for (const id of batch) pendingVideos.delete(id);
      for (const v of vids) {
        state.videos[v.id] = { ...v, fetchedAt: nowIso };
        summary.newVideos++;
      }
    }
    q.step = step;
  }

  async function fetchMissingChannels() {
    const have = new Set(Object.keys(state.channels));
    const missing = [...new Set(Object.values(state.videos).map((v) => v.channelId))].filter((id) => id && !have.has(id));
    const capped = missing.slice(0, config.maxNewChannelsPerRun ?? 400);
    if (!capped.length || !afford('channels', Math.ceil(capped.length / 50))) return;
    const step = q.step;
    q.step = 'channels';
    try {
      for (const c of await yt.channels(capped)) {
        state.channels[c.id] = { ...c, tracked: false, fetchedAt: nowIso };
        summary.newChannels++;
      }
    } catch (e) { skipTemporary(e); }
    q.step = step;
  }

  try {
    // 規則改變：之前被排除的影片可能現在要收錄 → 清空排除清單並重新回填頻道
    if (state.rulesVersion !== RULES_VERSION) {
      state.skipped = {};
      for (const c of Object.values(state.channels)) { delete c.backfillDone; delete c.backfillToken; }
      state.rulesVersion = RULES_VERSION;
    }

    // 0. 指定頻道（seeds.json 的 seedChannels）與頻道清單（channels/ 資料夾）一律追蹤
    q.step = 'channels';
    state.handles ??= {};
    const wanted = [
      ...(config.seedChannels ?? []).map((s) => ({ ...(typeof s === 'string' ? { id: s } : s), seed: true })),
      ...channelList.map((c) => ({ ...c, listed: true })),
    ];
    const resolved = [];
    for (const sd of wanted) {
      let id = sd.id;
      if (!id && sd.handle) {
        id = state.handles[sd.handle.toLowerCase()];
        if (!id) {
          if (!afford('channels')) continue;
          let c;
          try { c = await yt.channelByHandle(sd.handle); } catch (e) { skipTemporary(e); continue; }
          if (!c) { log(`找不到頻道 ${sd.handle}`); continue; }
          state.handles[sd.handle.toLowerCase()] = id = c.id;
          state.channels[c.id] ??= { ...c, tracked: false, fetchedAt: nowIso };
        }
      }
      if (id) resolved.push({ id, sd });
    }
    const unknownIds = [...new Set(resolved.map((r) => r.id).filter((id) => !state.channels[id]))];
    if (unknownIds.length && afford('channels', Math.ceil(unknownIds.length / 50))) {
      try {
        for (const c of await yt.channels(unknownIds)) state.channels[c.id] = { ...c, tracked: false, fetchedAt: nowIso };
      } catch (e) { skipTemporary(e); }
    }
    for (const { id, sd } of resolved) {
      const ch = state.channels[id];
      if (!ch) continue;
      ch.tracked = true;
      if (sd.seed) Object.assign(ch, { seed: true, seedAi: sd.seedAi === true });
      if (sd.listed) ch.listed = true;
    }
    summary.listed = Object.values(state.channels).filter((c) => c.listed).length;

    // 1. 30 天刷新（開發者政策要求定期重新取得或刪除 API 資料）——放最前面，確保一定做得到
    q.step = 'refresh';
    const stale = Object.values(state.videos)
      .filter((v) => olderThan(v.fetchedAt, config.refreshAfterDays ?? 25, now))
      .sort((a, b) => String(a.fetchedAt).localeCompare(String(b.fetchedAt)))
      .slice(0, (config.maxRefreshVideoCalls ?? 40) * 50)
      .map((v) => v.id);
    for (let i = 0; i < stale.length; i += 50) {
      const batch = stale.slice(i, i + 50);
      let got; // 只有成功取得回應時，才把沒出現的影片當成已刪除
      try { got = new Map((await yt.videos(batch)).map((v) => [v.id, v])); } catch (e) { skipTemporary(e); continue; }
      for (const id of batch) {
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
    if (staleCh.length && afford('channels', Math.ceil(staleCh.length / 50))) {
      let got = null;
      try { got = new Map((await yt.channels(staleCh)).map((c) => [c.id, c])); } catch (e) { skipTemporary(e); }
      if (got) for (const id of staleCh) {
        if (got.has(id)) Object.assign(state.channels[id], got.get(id), { fetchedAt: nowIso });
        else delete state.channels[id];
      }
    }

    // 2. 追新片：所有追蹤中的頻道看 RSS（免額度）
    q.step = 'rss';
    const tracked = Object.values(state.channels).filter((c) => c.tracked);
    const catchUp = tracked.filter((c) => c.catchUpDue); // 上次補到一半失敗的
    // RSS 免額度，另計重試時間；連續 40 個頻道都連不上就不再試，等下次
    const rssRetrier = new Retrier({ attempts: 3, timeoutMs: 15000, totalMs: 300000, maxGiveUps: Infinity, sleep: yt.retrier.sleep, clock: yt.retrier.clock });
    let rssDown = false;
    await pool(tracked, config.rssConcurrency ?? 8, async (ch) => {
      if (rssDown) { summary.rssErrors++; return; }
      try {
        const ids = await rssVideoIds(ch.id, fetchImpl, rssRetrier);
        summary.rssChecked++;
        const fresh = ids.filter((id) => !known(id));
        // 15 支全是沒看過的 → 中間可能還漏了更多，用上傳清單往回補
        if (ch.rssAt && ch.backfillDone && ids.length >= 15 && fresh.length === ids.length && !ch.catchUpDue) catchUp.push(ch);
        summary.rssNew += addVideoIds(ids);
        ch.rssAt = nowIso;
      } catch {
        summary.rssErrors++;
        if (rssRetrier.giveUps >= 40 && !rssDown) { rssDown = true; summary.skippedSteps.push('rss'); log('⚠️ RSS 連續失敗，其餘頻道留到下次'); }
      }
    });
    q.step = 'catchup';
    for (const ch of catchUp) ch.catchUpDue = true; // 補完才取消，中途停下的下次再補
    catchup: for (const ch of catchUp) {
      let token;
      for (let i = 0; i < (config.rssCatchUpPages ?? 4); i++) {
        if (!afford('playlistItems', 2)) continue catchup;
        let page;
        try { page = await yt.playlistPage(ch.uploads, token); } catch (e) {
          if (isGone(e)) { summary.apiSkipped++; break; }
          skipTemporary(e);
          continue catchup;
        }
        const { ids, next } = page;
        summary.catchUpPages++;
        const reachedOld = ids.some((id) => known(id) && !seenThisRun.has(id));
        addVideoIds(ids);
        token = next;
        if (reachedOld || !next) break;
      }
      delete ch.catchUpDue;
    }
    await fetchPendingVideos();

    // 3. 找新頻道：少量關鍵字搜尋，上限＝本次額度 × searchBudgetShare；關鍵字每天輪替
    q.step = 'search';
    const firstRun = !state.lastRun;
    const searchCapUnits = Math.floor(q.limit * (config.searchBudgetShare ?? 0.15));
    const maxSearches = Math.min(Math.floor(searchCapUnits / COSTS.search), config.maxSearchCalls ?? 12);
    const kws = (config.keywords ?? []).filter((k) => k.enabled !== false);
    const deep = firstRun || olderThan(state.lastDeepSearch, config.deepSearchEveryDays ?? 7, now);
    state.kwCursor ??= 0;
    state.kwLast ??= {};
    const plans = [];
    const prevDeep = state.lastDeepSearch;
    if (kws.length && maxSearches > 0) {
      const deepCalls = deep ? Math.min(Math.floor(maxSearches / 2), (config.deepSearchPages ?? 3) * 2) : 0;
      const dateCalls = Math.min(maxSearches - deepCalls, kws.length);
      for (let i = 0; i < dateCalls; i++) {
        const k = kws[(state.kwCursor + i) % kws.length];
        const last = state.kwLast[k.q];
        const publishedAfter = last
          ? iso(Date.parse(last) - (config.searchOverlapDays ?? 1) * DAY)
          : iso(now - (config.firstRunLookbackDays ?? 90) * DAY);
        plans.push({ k, order: 'date', publishedAfter, pages: 1, mark: true });
      }
      state.kwCursor = (state.kwCursor + dateCalls) % kws.length;
      if (deepCalls) {
        const pages = config.deepSearchPages ?? 3;
        const dk = Math.max(1, Math.floor(deepCalls / pages));
        state.deepCursor ??= 0;
        for (let i = 0; i < dk; i++) {
          const k = kws[(state.deepCursor + i) % kws.length];
          plans.push({ k, order: 'viewCount', publishedAfter: iso(now - (config.deepSearchLookbackDays ?? 365) * DAY), pages: Math.min(pages, deepCalls) });
        }
        state.deepCursor = (state.deepCursor + dk) % kws.length;
        state.lastDeepSearch = nowIso;
      }
    }
    outer: for (const pl of plans) {
      let token;
      for (let page = 0; page < pl.pages; page++) {
        if (summary.searched >= maxSearches || (q.bySteps.search ?? 0) + COSTS.search > searchCapUnits || !afford('search')) {
          summary.skippedSteps.push('search');
          break outer;
        }
        let items;
        // 失敗的關鍵字不更新 kwLast，下次輪到時會從上次成功的時間補搜
        try { items = await yt.searchVideos({ q: pl.k.q, order: pl.order, publishedAfter: pl.publishedAfter, relevanceLanguage: pl.k.relevanceLanguage, pageToken: token }); } catch (e) {
          if (!pl.mark) state.lastDeepSearch = prevDeep; // 深度搜尋沒做成，下次再做
          skipTemporary(e);
          break;
        }
        summary.searched++;
        addVideoIds(items.map((i) => i.videoId));
        if (pl.mark) state.kwLast[pl.k.q] = nowIso;
        token = items.nextPageToken;
        if (!token) break;
      }
    }
    await fetchPendingVideos();
    await fetchMissingChannels();

    // 4. 發現新頻道就加入追蹤：已收錄 ≥ promoteMinVideos 支劇
    q.step = 'channels';
    const cls = classifyAll(state, config);
    const incCount = {};
    for (const v of Object.values(state.videos)) if (cls[v.id]?.include) incCount[v.channelId] = (incCount[v.channelId] ?? 0) + 1;
    const trackedNow = Object.values(state.channels).filter((c) => c.tracked).length;
    let slots = Math.min((config.maxTrackedChannels ?? 3000) - trackedNow, config.maxNewTrackedPerRun ?? 300);
    const candidates = Object.entries(incCount)
      .filter(([id, n]) => n >= (config.promoteMinVideos ?? 1) && state.channels[id] && !state.channels[id].tracked && !(config.blockedChannels ?? []).includes(id))
      .sort((a, b) => b[1] - a[1]);
    const newlyTracked = new Set();
    for (const [id] of candidates) {
      if (slots-- <= 0) break;
      state.channels[id].tracked = true;
      newlyTracked.add(id);
    }
    summary.newlyTracked = newlyTracked.size;

    // 5. 補舊片：追蹤中的頻道逐頁往回抓上傳清單（每頁 50 支、1 unit），直到抓完
    q.step = 'backfill';
    let backfillPages = 0;
    const maxBackfill = config.backfillPagesPerRun ?? 200;
    const prio = (c) => (c.seed ? 3 : c.listed ? 2 : newlyTracked.has(c.id) ? 1 : 0);
    const needBackfill = Object.values(state.channels)
      .filter((c) => c.tracked && c.uploads && !c.backfillDone)
      .sort((a, b) => prio(b) - prio(a));
    for (const ch of needBackfill) {
      const limit = ch.seed ? (config.backfillPagesPerSeed ?? 20) : (config.backfillPagesPerChannel ?? 4);
      for (let i = 0; i < limit && backfillPages < maxBackfill + (ch.seed ? limit : 0); i++) {
        if (!afford('playlistItems', 2)) { summary.skippedSteps.push('backfill'); break; }
        let page;
        try { page = await yt.playlistPage(ch.uploads, ch.backfillToken ?? undefined); } catch (e) {
          if (!isGone(e)) { skipTemporary(e); break; } // 翻頁位置沒動，下次從同一頁接著抓
          summary.apiSkipped++;
          log(`  略過頻道 ${ch.id} 的上傳清單（${e.reason || e.status}）`);
          ch.backfillDone = true; ch.backfillToken = null;
          break;
        }
        const { ids, next } = page;
        backfillPages++;
        addVideoIds(ids);
        ch.backfillToken = next;
        if (!next) { ch.backfillDone = true; break; }
      }
      if (pendingVideos.size >= 2000) await fetchPendingVideos();
      if (!afford('playlistItems', 2)) break;
    }
    summary.backfillPages = backfillPages;
    await fetchPendingVideos();

    // 6. 播放清單：每 playlistRefreshDays 天看一次；清單內容只在新增或集數變動時重抓
    q.step = 'playlists';
    let plFetches = 0;
    const trackedAll = Object.values(state.channels).filter((c) => c.tracked);
    summary.tracked = trackedAll.length;
    for (const ch of trackedAll) {
      if (!olderThan(ch.playlistsCheckedAt, config.playlistRefreshDays ?? 7, now)) continue;
      if (!afford('playlists', 5)) { summary.skippedSteps.push('playlists'); break; }
      let pls;
      try { pls = await yt.channelPlaylists(ch.id, 4); } catch (e) {
        if (!isGone(e)) { skipTemporary(e); continue; }
        summary.apiSkipped++; ch.playlistsCheckedAt = nowIso; continue;
      }
      const prevChecked = ch.playlistsCheckedAt;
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
        if (plFetches >= (config.maxPlaylistFetches ?? 120) || !afford('playlistItems', 12)) continue;
        let items;
        try { items = await yt.playlistVideoIds(pl.id, 10); } catch (e) {
          if (!isGone(e)) { ch.playlistsCheckedAt = prevChecked; skipTemporary(e); continue; } // 保留舊清單，下次再看
          summary.apiSkipped++;
          delete state.playlists[pl.id];
          continue;
        }
        plFetches++;
        state.playlists[pl.id] = { ...pl, items, fetchedAt: nowIso };
        addVideoIds(items);
      }
    }
    summary.playlistsFetched = plFetches;
    await fetchPendingVideos();
    await fetchMissingChannels();
  } catch (e) {
    if (e instanceof QuotaExceeded) {
      summary.stoppedByQuota = true;
      log(`⚠️ ${e.message}，已取得的資料仍會輸出。`);
    } else if (e instanceof ServiceDown) {
      summary.stoppedByOutage = true;
      log(`⚠️ ${e.message}。這次提早結束，已取得的資料仍會輸出，其餘下次再補。`);
    } else throw e;
  }
  q.step = 'other';
  summary.skippedSteps = [...new Set(summary.skippedSteps)];
  summary.retries = yt.retrier.retries;
  const left = [...pendingVideos].filter((id) => !known(id));
  summary.pendingVideos = left.length;
  if (left.length) state.pending = left;
  else delete state.pending;

  prune(state, config);
  state.lastRun = nowIso;
  recordQuota(state, now, q);
  return summary;
}

/** 記下今天（太平洋時間）已用多少，並保留最近 14 天的用量明細 */
export function recordQuota(state, now, quota) {
  const day = pacificDay(now);
  const prev = state.quotaDay?.day === day ? state.quotaDay.used : 0;
  state.quotaDay = { day, used: prev + quota.used };
  state.quotaHistory ??= [];
  state.quotaHistory.push({ at: iso(now), day, used: quota.used, calls: { ...quota.calls }, bySteps: { ...quota.bySteps } });
  state.quotaHistory = state.quotaHistory.slice(-30);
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
