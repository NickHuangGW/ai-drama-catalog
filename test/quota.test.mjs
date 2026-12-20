import test from 'node:test';
import assert from 'node:assert/strict';
import { YouTube, Quota } from '../pipeline/youtube.mjs';
import { update, emptyState, budgetForRun, pacificDay } from '../pipeline/update.mjs';
import { mockFetch, mockData } from '../pipeline/mock.mjs';
import { parseChannelRef, parseSubscriptionsCsv, parseChannelText } from '../pipeline/channels.mjs';

const base = {
  quotaBudget: 8000,
  includeLanguages: ['zh-Hant', 'zh-Hans', 'zh'],
  keywords: Array.from({ length: 30 }, (_, i) => ({ q: `kw${i}` })),
  seedChannels: [],
};
const NOW = Date.parse('2026-12-01T12:00:00Z');
const run = async (state, cfg, budget, opts = {}) => {
  const fetchImpl = opts.fetchImpl ?? mockFetch();
  const quota = new Quota(budget);
  const summary = await update(state, cfg, { yt: new YouTube({ key: 'k', quota, fetchImpl }), fetchImpl, now: opts.now ?? NOW, log: () => {}, channelList: opts.channelList ?? [] });
  return { summary, quota };
};

test('頻道參照：ID、網址、@代號', () => {
  assert.deepEqual(parseChannelRef('UCX-aRQ8LjZ_Gp448l3iq_Ow'), { id: 'UCX-aRQ8LjZ_Gp448l3iq_Ow' });
  assert.deepEqual(parseChannelRef('https://www.youtube.com/channel/UCX-aRQ8LjZ_Gp448l3iq_Ow/videos'), { id: 'UCX-aRQ8LjZ_Gp448l3iq_Ow' });
  assert.deepEqual(parseChannelRef('https://www.youtube.com/@YunqueDrama/videos'), { handle: '@YunqueDrama' });
  assert.deepEqual(parseChannelRef('https://www.youtube.com/%40%E6%88%8F%E5%A4%96%E4%BA%BA'), { handle: '@戏外人' });
  assert.deepEqual(parseChannelRef('@04-te4wu'), { handle: '@04-te4wu' });
  assert.equal(parseChannelRef('隨便寫寫'), null);
});

test('Takeout subscriptions.csv（英文或中文欄名、引號）', () => {
  const en = 'Channel Id,Channel Url,Channel Title\nUCX-aRQ8LjZ_Gp448l3iq_Ow,http://www.youtube.com/channel/UCX-aRQ8LjZ_Gp448l3iq_Ow,云阙短剧\nUC7nzkmQ0HY8P81OT0N4nTdQ,http://www.youtube.com/channel/UC7nzkmQ0HY8P81OT0N4nTdQ,"戏外人,劇集屋"\n';
  assert.deepEqual(parseSubscriptionsCsv(en), [
    { id: 'UCX-aRQ8LjZ_Gp448l3iq_Ow', title: '云阙短剧' },
    { id: 'UC7nzkmQ0HY8P81OT0N4nTdQ', title: '戏外人,劇集屋' },
  ]);
  const zh = '\uFEFF頻道 ID,頻道網址,頻道標題\r\nUCdCSJiEltSzZ2GtmS35nzEg,http://www.youtube.com/channel/UCdCSJiEltSzZ2GtmS35nzEg,颜落专属\r\n';
  assert.deepEqual(parseSubscriptionsCsv(zh), [{ id: 'UCdCSJiEltSzZ2GtmS35nzEg', title: '颜落专属' }]);
  assert.deepEqual(parseChannelText('# 註解\nhttps://www.youtube.com/@abc # 好看\n\nUCdCSJiEltSzZ2GtmS35nzEg\n'), [
    { handle: '@abc', title: '好看' },
    { id: 'UCdCSJiEltSzZ2GtmS35nzEg', title: '' },
  ]);
});

test('每日預算：同一個太平洋時間日的多次執行合計不超過 quotaBudget', () => {
  const state = emptyState();
  assert.equal(pacificDay(Date.parse('2026-12-20T07:59:00Z')), '2026-12-19');
  assert.equal(pacificDay(Date.parse('2026-12-20T08:01:00Z')), '2026-12-20');
  state.quotaDay = { day: pacificDay(NOW), used: 6500 };
  assert.equal(budgetForRun(state, base, NOW).budget, 1500);
  assert.equal(budgetForRun(state, base, NOW, 1000).budget, 0); // --budget 1000 已被今天用掉
  assert.equal(budgetForRun(state, base, NOW + 86400000).budget, 8000); // 隔天重置
});

test('搜尋只用額度的一部分，其餘留給 RSS／回填／補資料', async () => {
  const { quota, summary } = await run(emptyState(), { ...base, searchBudgetShare: 0.1, maxSearchCalls: 99 }, 8000);
  assert.ok(quota.calls.search <= 8, `search ${quota.calls.search}`);
  assert.ok((quota.bySteps.search ?? 0) <= 800);
});

test('預算保護：額度很少時略過搜尋，不會撞到上限', async () => {
  const { quota, summary } = await run(emptyState(), { ...base, reserveUnits: 50 }, 120);
  assert.equal(quota.calls.search ?? 0, 0);
  assert.equal(summary.stoppedByQuota, false);
  assert.ok(quota.used <= 120);
});

test('關鍵字每天輪替', async () => {
  const state = emptyState();
  const cfg = { ...base, maxSearchCalls: 5, deepSearchEveryDays: 999 };
  await run(state, cfg, 8000);
  const first = Object.keys(state.kwLast);
  await run(state, cfg, 8000, { now: NOW + 86400000 });
  const second = Object.keys(state.kwLast).filter((k) => !first.includes(k));
  assert.ok(second.length >= 3, '第二天應換一批關鍵字');
});

test('頻道清單：匯入的頻道會被追蹤並回填，不需要搜尋', async () => {
  const state = emptyState();
  const A = mockData().channels[0].id;
  const { summary, quota } = await run(state, { ...base, keywords: [] }, 8000, { channelList: [{ id: A, title: '示範' }] });
  assert.ok(state.channels[A].tracked && state.channels[A].listed);
  assert.equal(summary.listed, 1);
  assert.equal(quota.calls.search ?? 0, 0);
  assert.ok(Object.values(state.videos).some((v) => v.channelId === A));
});

test('RSS：已追蹤頻道免額度偵測新片；15 支全是新的才用上傳清單補', async () => {
  const data = mockData();
  const A = data.channels[0];
  const state = emptyState();
  const cfg = { ...base, keywords: [] };
  await run(state, cfg, 8000, { fetchImpl: mockFetch(data), channelList: [{ id: A.id }] });
  // 第二天：沒新片 → 只用 RSS，不花額度在 A 的上傳清單
  const r2 = await run(state, cfg, 8000, { fetchImpl: mockFetch(data), now: NOW + 86400000, channelList: [{ id: A.id }] });
  assert.equal(r2.quota.calls.playlistItems ?? 0, 0);
  assert.ok(r2.summary.rssChecked >= 1);
  // 第三天：一口氣上了 20 支新片 → RSS 只看到 15 支，觸發補抓
  const fresh = Array.from({ length: 20 }, (_, i) => `newvid${String(i).padStart(5, "0")}`);
  for (const id of fresh) data.videos.unshift({ id, snippet: { channelId: A.id, title: `AI短劇《新劇》第${20 - Number(id.slice(6))}集`, description: '', publishedAt: '2026-12-02T00:00:00Z', tags: [] }, contentDetails: { duration: 'PT2M' }, statistics: { viewCount: '1' } });
  data.uploads[A.uploads] = [...fresh, ...data.uploads[A.uploads]];
  const r3 = await run(state, cfg, 8000, { fetchImpl: mockFetch(data), now: NOW + 2 * 86400000, channelList: [{ id: A.id }] });
  assert.ok(r3.summary.catchUpPages >= 1);
  for (const id of fresh) assert.ok(state.videos[id], id);
});

test('執行後記下當日用量與各步驟明細', async () => {
  const state = emptyState();
  const { quota } = await run(state, base, 8000);
  assert.equal(state.quotaDay.used, quota.used);
  assert.equal(state.quotaHistory.length, 1);
  assert.ok(state.quotaHistory[0].bySteps.search > 0);
});

test('清單 404（已刪除／私人）只略過那一個，不會中止整次執行', async () => {
  const data = mockData();
  const [A, B] = data.channels;
  const inner = mockFetch(data);
  const fetchImpl = async (url, ...rest) => {
    if (String(url).includes('playlistItems') && String(url).includes(`playlistId=${A.uploads}`)) {
      return new Response(JSON.stringify({ error: { errors: [{ reason: 'playlistNotFound' }] } }), { status: 404 });
    }
    return inner(url, ...rest);
  };
  const state = emptyState();
  const { summary } = await run(state, { ...base, keywords: [] }, 8000, { fetchImpl, channelList: [{ id: A.id }, { id: B.id }] });
  assert.ok(summary.apiSkipped >= 1);
  assert.equal(state.channels[A.id].backfillDone, true);
  assert.ok(Object.values(state.videos).some((v) => v.channelId === B.id));
});
