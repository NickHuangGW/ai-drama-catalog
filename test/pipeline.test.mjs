import test from 'node:test';
import assert from 'node:assert/strict';
import { YouTube, Quota, QuotaExceeded, rssVideoIds } from '../pipeline/youtube.mjs';
import { update, emptyState } from '../pipeline/update.mjs';
import { assemble } from '../pipeline/assemble.mjs';
import { mockFetch } from '../pipeline/mock.mjs';

const config = {
  quotaBudget: 3000,
  maxSearchCalls: 2,
  promoteMinVideos: 2,
  includeLanguages: ['zh-Hant', 'zh-Hans', 'zh'],
  keywords: [{ q: 'AI短劇' }, { q: 'AI短剧' }, { q: '不會用到', enabled: false }],
  seedChannels: [],
  blockedChannels: [],
  blockedWords: [],
};
const NOW = Date.parse('2026-12-01T12:00:00Z');

async function runMock(cfg = config, budget = 3000) {
  const fetchImpl = mockFetch();
  const quota = new Quota(budget);
  const yt = new YouTube({ key: 'TEST', quota, fetchImpl });
  const state = emptyState();
  const summary = await update(state, cfg, { yt, fetchImpl, now: NOW, log: () => {} });
  return { state, summary, quota, ...assemble(state, cfg) };
}

test('Quota：超過上限會丟出 QuotaExceeded', () => {
  const q = new Quota(150);
  q.spend('search');
  assert.equal(q.used, 100);
  assert.throws(() => q.spend('search'), QuotaExceeded);
  q.spend('videos');
  assert.equal(q.used, 101);
});

test('API 請求帶 key，但日誌不含 key', async () => {
  const urls = [];
  const logs = [];
  const yt = new YouTube({
    key: 'SECRET123',
    quota: new Quota(100),
    fetchImpl: async (u) => (urls.push(u), { ok: true, json: async () => ({ items: [] }) }),
    log: (m) => logs.push(m),
  });
  await yt.videos(['a', 'b']);
  assert.match(urls[0], /key=SECRET123/);
  assert.ok(logs.every((l) => !l.includes('SECRET123')));
});

test('403 quotaExceeded 轉成 QuotaExceeded', async () => {
  const yt = new YouTube({
    key: 'k',
    quota: new Quota(1000),
    fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ error: { errors: [{ reason: 'quotaExceeded' }] } }) }),
  });
  await assert.rejects(yt.videos(['a']), QuotaExceeded);
});

test('RSS 解析', async () => {
  const ids = await rssVideoIds('UCx', async () => ({ ok: true, text: async () => '<yt:videoId>abcDEF12345</yt:videoId><yt:videoId>zzzZZZ99999</yt:videoId>' }));
  assert.deepEqual(ids, ['abcDEF12345', 'zzzZZZ99999']);
});

test('完整流程（模擬資料）：劇、集、去雜訊', async () => {
  const { series, quota, summary } = await runMock();
  const byTitle = Object.fromEntries(series.map((s) => [s.title, s]));

  // 播放清單型：6 集、依清單順序、不含預告
  const rev = byTitle['霸總的復仇'];
  assert.ok(rev, '應有《霸總的復仇》');
  assert.equal(rev.playlistId, 'PLmockA_revenge');
  assert.deepEqual(rev.episodes.map((e) => e.n), [1, 2, 3, 4, 5, 6]);

  // 標題分組型（中文數字集數）＋轉繁體顯示
  const xx = byTitle['修仙归来'];
  assert.equal(xx.epCount, 4);
  assert.equal(xx.titleHant, '修仙歸來');
  assert.deepEqual(xx.episodes.map((e) => e.n), [1, 2, 3, 4]);

  // 合輯
  assert.equal(byTitle['逆天邪神'].type, 'compilation');
  // 年齡限制
  assert.equal(byTitle['午夜凶宅'].ageRestricted, true);
  // 排除：教學、vlog、英文（語言設定）
  const all = series.flatMap((s) => s.episodes.map((e) => e.v));
  for (const id of ['mA_tut', 'mA_tr', 'mC_vlog', 'mD_1']) assert.ok(!all.includes(id), id);
  // 每支影片只屬於一部劇
  assert.equal(new Set(all).size, all.length);
    // 第一次執行：2 個關鍵字依日期＋2 個依觀看數（深度搜尋），其餘呼叫都是 1 unit
  assert.equal(quota.calls.search, 4);
  assert.ok(quota.used < 500);
  assert.equal(summary.stoppedByQuota, false);
});

test('配額不足時停止，但仍保留已取得的資料', async () => {
  const { summary, quota } = await runMock(config, 150);
  assert.equal(summary.stoppedByQuota, false); // 搜尋前就檢查 canSpend，不會硬撞上限
  assert.ok(quota.used <= 150);
});

test('第二次執行：沒有新內容時不重抓播放清單內容，30 天刷新會移除已消失的影片', async () => {
  const fetchImpl = mockFetch();
  const state = emptyState();
  await update(state, config, { yt: new YouTube({ key: 'k', quota: new Quota(3000), fetchImpl }), fetchImpl, now: NOW, log: () => {} });

  const q2 = new Quota(3000);
  await update(state, config, { yt: new YouTube({ key: 'k', quota: q2, fetchImpl }), fetchImpl, now: NOW + 2 * 86400000, log: () => {} });
  assert.equal(q2.calls.playlistItems ?? 0, 0);

  // 30 天後：假裝某支影片被刪除
  const gone = 'mB_x1';
  const fetchGone = async (url) => {
    const res = await fetchImpl(url);
    if (!url.includes('/videos?')) return res;
    const body = await res.json();
    return { ok: true, json: async () => ({ items: body.items.filter((i) => i.id !== gone) }) };
  };
  const s = await update(state, config, { yt: new YouTube({ key: 'k', quota: new Quota(3000), fetchImpl: fetchGone }), fetchImpl: fetchGone, now: NOW + 40 * 86400000, log: () => {} });
  assert.ok(s.refreshed > 0);
  assert.ok(!state.videos[gone]);
});

test('跨頻道同名劇標記 alt', () => {
  const mk = (id, ch, title) => ({ id, channelId: ch, title, description: '', duration: 200, publishedAt: '2026-11-01T00:00:00Z' });
  const state = {
    channels: { A: { id: 'A', title: 'AI短劇A' }, B: { id: 'B', title: 'AI短剧B' } },
    playlists: {},
    videos: Object.fromEntries([
      mk('a1', 'A', '《霸總的復仇》第1集'), mk('a2', 'A', '《霸總的復仇》第2集'),
      mk('b1', 'B', '《霸总的复仇》第1集'), mk('b2', 'B', '《霸总的复仇》第2集'),
    ].map((v) => [v.id, v])),
  };
  const { series } = assemble(state, {});
  assert.equal(series.length, 2);
  assert.ok(series.every((s) => s.alt?.length === 1));
});

test('綜合播放清單（多部不同的劇）不會被當成一部劇', () => {
  const mk = (id, title) => ({ id, channelId: 'A', title, description: '', duration: 600, publishedAt: '2026-11-01T00:00:00Z' });
  const titles = ['《霸總的復仇》第1集', '《重生之千金》第1集', '《修仙歸來》第3集', '《末世求生》第2集'];
  const vids = titles.map((t, i) => mk(`m${i}`, t));
  const state = {
    channels: { A: { id: 'A', title: 'AI短劇工坊' } },
    playlists: { PL1: { id: 'PL1', channelId: 'A', title: '26年 最熱門 AI短劇', itemCount: 4, items: vids.map((v) => v.id) } },
    videos: Object.fromEntries(vids.map((v) => [v.id, v])),
  };
  const { series } = assemble(state, {});
  assert.ok(series.every((s) => !s.playlistId));
  assert.equal(series.length, 4);
});

test('同一部劇的播放清單：劇名取自影片標題', () => {
  const mk = (id, title) => ({ id, channelId: 'A', title, description: '', duration: 120, publishedAt: '2026-11-01T00:00:00Z' });
  const vids = [1, 2, 3].map((n) => mk(`e${n}`, `AI短劇《霸總的復仇》第${n}集｜他後悔了`));
  const state = {
    channels: { A: { id: 'A', title: 'AI短劇工坊' } },
    playlists: { PL2: { id: 'PL2', channelId: 'A', title: '精選短劇', itemCount: 3, items: vids.map((v) => v.id) } },
    videos: Object.fromEntries(vids.map((v) => [v.id, v])),
  };
  const { series } = assemble(state, {});
  assert.equal(series.length, 1);
  assert.equal(series[0].playlistId, 'PL2');
  assert.equal(series[0].title, '霸總的復仇');
});

test('回填：追蹤頻道逐頁抓上傳清單，非劇影片只留 id 不再重抓', async () => {
  const fetchImpl = mockFetch();
  const state = emptyState();
  await update(state, config, { yt: new YouTube({ key: 'k', quota: new Quota(3000), fetchImpl }), fetchImpl, now: NOW, log: () => {} });
  const tracked = Object.values(state.channels).filter((c) => c.tracked);
  assert.ok(tracked.length > 0);
  assert.ok(tracked.every((c) => c.backfillDone));
  assert.ok(state.skipped.mA_tut, '教學影片只留 id');
  assert.ok(!state.videos.mA_tut);
  // 第二次：RSS 又看到同樣的影片，不應再呼叫 videos.list
  const q2 = new Quota(3000);
  await update(state, config, { yt: new YouTube({ key: 'k', quota: q2, fetchImpl }), fetchImpl, now: NOW + 86400000, log: () => {} });
  assert.equal(q2.calls.videos ?? 0, 0);
});

test('種子頻道可用 @代號，且只查一次', async () => {
  const fetchImpl = mockFetch();
  const cfg = { ...config, keywords: [], seedChannels: [{ handle: '@demoA', seedAi: true }, { handle: '@nobody' }] };
  const state = emptyState();
  await update(state, cfg, { yt: new YouTube({ key: 'k', quota: new Quota(3000), fetchImpl }), fetchImpl, now: NOW, log: () => {} });
  const id = state.handles['@demoa'];
  assert.ok(id && state.channels[id].tracked && state.channels[id].seedAi);
  const q2 = new Quota(3000);
  await update(state, cfg, { yt: new YouTube({ key: 'k', quota: q2, fetchImpl }), fetchImpl, now: NOW + 86400000, log: () => {} });
  assert.ok((q2.calls.channels ?? 0) <= 1); // 只剩查不到的 @nobody 會再查
});
