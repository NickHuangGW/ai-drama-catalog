import test from 'node:test';
import assert from 'node:assert/strict';
import { YouTube, Quota, QuotaExceeded, rssVideoIds } from '../pipeline/youtube.mjs';
import { Retrier, ServiceDown, TemporaryError, isTemporary } from '../pipeline/retry.mjs';
import { update, emptyState } from '../pipeline/update.mjs';
import { mockFetch, mockData } from '../pipeline/mock.mjs';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const res = (status, reason, message = '') => new Response(JSON.stringify({ error: { message, errors: [{ reason }] } }), { status });
const ok = (items = []) => new Response(JSON.stringify({ items }));
const netErr = () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }); };
/** 不真的等待：記下每次等多久 */
const fast = (waits = [], extra = {}) => ({ sleep: async (ms) => { waits.push(ms); }, random: () => 0, ...extra });
const client = (steps, { budget = 1000, waits = [], retry = {} } = {}) => {
  let n = 0;
  const quota = new Quota(budget);
  const yt = new YouTube({ key: 'SECRET123', quota, retry: fast(waits, retry), fetchImpl: async () => { const s = steps[Math.min(n++, steps.length - 1)]; return s(); } });
  return { yt, quota, waits, tries: () => n };
};

test('斷線、5xx、429、每分鐘限流、內容不完整：重試後成功，間隔加倍，每次都計入額度', async () => {
  const bad = [netErr, () => res(503, 'backendError'), () => res(429, 'rateLimitExceeded'), () => res(403, 'userRateLimitExceeded'), () => new Response('{"items":[')];
  for (const b of bad) {
    const c = client([b, b, b, () => ok()]);
    assert.deepEqual(await c.yt.videos(['a']), []);
    assert.deepEqual(c.waits, [2000, 4000, 8000]);
    assert.equal(c.quota.used, 4);
  }
});

test('逾時會中斷並重試', async () => {
  let n = 0;
  const yt = new YouTube({ key: 'k', quota: new Quota(10), retry: fast([], { timeoutMs: 20 }), fetchImpl: (_, { signal }) => (n++ ? Promise.resolve(ok()) : new Promise((_, rej) => {
    const keep = setTimeout(() => {}, 1000);
    signal.addEventListener('abort', () => { clearTimeout(keep); rej(signal.reason); });
  })) });
  await yt.videos(['a']);
  assert.equal(n, 2);
});

test('額度用完、金鑰錯誤、權限不足：不重試', async () => {
  for (const [r, type] of [[() => res(403, 'quotaExceeded'), QuotaExceeded], [() => res(403, 'dailyLimitExceeded'), QuotaExceeded], [() => res(429, 'rateLimitExceeded', "Quota exceeded: 'Queries per day'"), QuotaExceeded], [() => res(400, 'keyInvalid'), Error], [() => res(403, 'accessNotConfigured'), Error], [() => res(404, 'notFound'), Error]]) {
    const c = client([r]);
    await assert.rejects(c.yt.videos(['a']), (e) => e instanceof type && !isTemporary(e));
    assert.equal(c.tries(), 1);
  }
});

test('重試有次數上限；搜尋最多 2 次；額度不夠就不再試；錯誤訊息不含金鑰', async () => {
  const a = client([netErr]);
  await assert.rejects(a.yt.videos(['a']), (e) => isTemporary(e) && !`${e.stack}${JSON.stringify(e)}`.includes('SECRET123'));
  assert.equal(a.tries(), 4);
  const b = client([netErr]);
  await assert.rejects(b.yt.searchVideos({ q: 'x' }), isTemporary);
  assert.equal(b.quota.used, 200);
  const c = client([netErr], { budget: 150 });
  await assert.rejects(c.yt.searchVideos({ q: 'x' }), isTemporary);
  assert.equal(c.quota.used, 100);
});

test('總時間上限與連續失敗上限；Retry-After 不超過單次等待上限', async () => {
  const waits = [];
  const r = new Retrier(fast(waits, { attempts: 99, totalMs: 100000, maxMs: 60000 }));
  await assert.rejects(r.run(async () => { throw new TemporaryError('x'); }), isTemporary);
  assert.ok(waits.reduce((x, y) => x + y, 0) <= 100000);
  const c = client([netErr]);
  await assert.rejects(c.yt.videos(['a']), isTemporary);
  await assert.rejects(c.yt.videos(['a']), isTemporary);
  await assert.rejects(c.yt.videos(['a']), ServiceDown);
  const d = client([() => new Response('{}', { status: 503, headers: { 'retry-after': '9999' } }), () => ok()]);
  await d.yt.videos(['a']);
  assert.deepEqual(d.waits, [60000]);
});

test('RSS：5xx 會重試，404 不會', async () => {
  let n = 0;
  const xml = '<yt:videoId>abcdefghijk</yt:videoId>';
  assert.deepEqual(await rssVideoIds('UC1', async () => (n++ ? new Response(xml) : new Response('', { status: 500 })), new Retrier(fast())), ['abcdefghijk']);
  n = 0;
  await assert.rejects(rssVideoIds('UC1', async () => (n++, new Response('', { status: 404 })), new Retrier(fast())));
  assert.equal(n, 1);
});

// ---- 整次更新 ----
const cfg = { quotaBudget: 8000, includeLanguages: [], keywords: [], seedChannels: [], reserveUnits: 10 };
const list = mockData().channels.map((c) => ({ id: c.id }));
const run = (state, wrap, now = NOW, budget = 8000, config = cfg) => {
  const inner = mockFetch();
  const fetchImpl = async (url, o) => (await wrap?.(String(url))) ?? inner(url, o);
  const quota = new Quota(budget);
  return update(state, config, { yt: new YouTube({ key: 'k', quota, fetchImpl, retry: fast() }), fetchImpl, now, log: () => {}, channelList: list }).then((summary) => ({ summary, quota }));
};
const ids = (s) => Object.keys(s.videos).sort();
const full = async () => { const s = emptyState(); await run(s); return s; };

test('補資料時中斷：翻頁進度與待抓影片都留下，下次補齊，一支都不少', async () => {
  const want = ids(await full());
  const s = emptyState();
  const { summary } = await run(s, (u) => (u.includes('/videos?') ? netErr() : null));
  assert.ok(summary.temporaryErrors > 0 || summary.stoppedByOutage);
  assert.equal(ids(s).length, 0);
  assert.ok(s.pending.length > 0);
  const next = JSON.parse(JSON.stringify(s));
  await run(next, null, NOW + 86400000);
  assert.deepEqual(ids(next), want);
  assert.equal(next.pending, undefined);
});

test('YouTube 完全連不上：不丟錯、舊資料一筆不少、用量有記錄且不超過預算', async () => {
  const s = await full();
  const before = JSON.parse(JSON.stringify(s));
  const later = NOW + 26 * 86400000; // 全部影片都到了該刷新的時候
  const { summary, quota } = await run(s, netErr, later);
  assert.equal(summary.stoppedByOutage, true);
  assert.equal(summary.removed, 0);
  assert.deepEqual(s.videos, before.videos);
  assert.deepEqual(s.playlists, before.playlists);
  assert.deepEqual(Object.keys(s.channels), Object.keys(before.channels));
  assert.equal(s.quotaDay.used, quota.used);
  assert.ok(quota.used > 0 && quota.used <= 12);
});

test('單一頻道的上傳清單暫時失敗：其他頻道照常，該頻道下次接著補', async () => {
  const [A, B] = mockData().channels;
  const s = emptyState();
  await run(s, (u) => (u.includes(`playlistId=${A.uploads}`) ? res(503, 'backendError') : null));
  assert.ok(!s.channels[A.id].backfillDone);
  assert.ok(s.channels[B.id].backfillDone);
  await run(s, null, NOW + 86400000);
  assert.ok(s.channels[A.id].backfillDone);
});

test('金鑰錯誤：整次更新失敗（不會部署），不當成暫時性錯誤', async () => {
  await assert.rejects(run(emptyState(), (u) => (u.includes('googleapis') ? res(400, 'keyInvalid') : null)), /keyInvalid/);
});

test('搜尋失敗：關鍵字不算搜過，深度搜尋下次重做', async () => {
  const s = emptyState();
  const c = { ...cfg, keywords: [{ q: 'k1' }, { q: 'k2' }], deepSearchPages: 1 };
  await run(s, (u) => (u.includes('/search?') ? netErr() : null), NOW, 8000, c);
  assert.deepEqual(s.kwLast, {});
  assert.ok(!s.lastDeepSearch);
});
