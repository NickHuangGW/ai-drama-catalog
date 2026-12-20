import test from 'node:test';
import assert from 'node:assert/strict';
import { buildShards, shardOf, INDEX_COLS, TITLE_MAX } from '../pipeline/shards.mjs';
import { fold } from '../pipeline/text.mjs';

const long = '為了給哥哥湊彩禮，親娘竟要把我嫁給屠夫！毅然逃婚後被退伍軍人救下，他替我退還彩禮';
const mk = (i, extra = {}) => ({
  id: `g_${i}`, title: `劇${i}`, channel: { id: `UC${i % 3}`, title: `頻道${i % 3}` }, lang: 'zh-Hant', type: 'series', tags: ['重生'],
  playlistId: null, episodes: [{ v: `v${i}a`, d: 100, t: `劇${i} 第1集 神醫歸來` }, { v: `v${i}b`, d: 200, t: `劇${i} 第2集` }],
  epCount: 2, duration: 300, avgDuration: 150, views: i * 10, publishedAt: '2026-12-01T00:00:00Z', updatedAt: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}T00:00:00Z`,
  ageRestricted: false, ai: i % 2 === 0, thumb: `v${i}a`, ...extra,
});
const catalog = {
  generatedAt: '2026-12-20T00:00:00Z', genres: ['重生', '古裝宮廷'],
  series: [...Array.from({ length: 600 }, (_, i) => mk(i)), mk(999, { id: 'v_abc', thumb: 'abc', type: 'compilation', title: long, episodes: [{ v: 'abc', d: 5000 }], epCount: 1, desc: '說明' })],
};

test('分片：每部劇都在索引、也在對應的詳情分片', () => {
  const { files, shards } = buildShards(catalog);
  const idx = files['data/index.json'];
  assert.equal(idx.rows.length, catalog.series.length);
  assert.deepEqual(idx.cols, INDEX_COLS);
  assert.equal(shards, 3);
  for (const s of catalog.series) {
    const d = files[`data/d/${shardOf(s.id, shards)}.json`].series[s.id];
    assert.ok(d, s.id);
    assert.equal(d.episodes.length, s.episodes.length);
  }
  // 所有檔案同一個版本號
  const vers = new Set(Object.values(files).map((f) => f.ver));
  assert.equal(vers.size, 1);
});

test('索引精簡：長劇名截短、完整劇名在詳情、縮圖與 id 重複時省略', () => {
  const { files, shards } = buildShards(catalog);
  const idx = files['data/index.json'];
  const c = Object.fromEntries(INDEX_COLS.map((k, i) => [k, i]));
  const row = idx.rows.find((r) => r[c.id] === 'v_abc');
  assert.ok([...row[c.title]].length <= TITLE_MAX);
  assert.ok(row[c.title].endsWith('…'));
  assert.equal(row[c.thumb], '');
  assert.equal(files[`data/d/${shardOf('v_abc', shards)}.json`].series.v_abc.title, long);
  assert.equal(idx.channels.length, 3);
});

test('搜尋不因拆檔而漏：完整劇名與集數標題都在 search.json', () => {
  const { files } = buildShards(catalog);
  const idx = files['data/index.json'];
  const q = files['data/search.json'].q;
  assert.equal(q.length, idx.rows.length);
  const i = idx.rows.findIndex((r) => r[0] === 'v_abc');
  assert.ok(q[i].includes(fold('退伍軍人')), '被截掉的劇名後半段要搜得到');
  assert.ok(q[0].includes(fold('神醫歸來')), '集數標題要搜得到');
});

test('首屏 top.json 很小，含最近更新與最熱門', () => {
  const { files } = buildShards(catalog, { topN: 20 });
  const top = files['data/top.json'];
  assert.ok(top.partial);
  assert.ok(top.rows.length <= 40 && top.rows.length >= 20);
  assert.equal(top.total, catalog.series.length);
  assert.ok(top.rows.some((r) => r[0] === 'g_599'), '最熱門');
  assert.ok(JSON.stringify(top).length < JSON.stringify(files['data/index.json']).length / 5);
});
