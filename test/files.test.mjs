import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { writeJsonGz, writeState, readState } from '../pipeline/files.mjs';
import { assemble, MAX_SAME_TITLE } from '../pipeline/assemble.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cat-'));

const sample = () => ({
  version: 1, lastRun: null, kwLast: { 'AI短劇': 'x' }, pending: ['p1'],
  channels: { c1: { id: 'c1', title: '引號"與\n換行😀' } }, playlists: {},
  videos: { v1: { t: '劇', d: null }, v2: { t: 'b' } }, skipped: { s1: 1, s2: 1 },
});

test('catalog.json.gz 解壓後與 JSON.stringify 完全相同', async () => {
  const obj = { a: 1, n: null, u: undefined, s: '引號"與\n換行😀', list: [1, null, { x: [1, { y: 2 }], z: undefined }], empty: [], o: {}, videos: { v1: { t: '劇' }, v2: { t: 'b', u: undefined } } };
  const f = path.join(tmp(), 'x.json.gz');
  await writeJsonGz(f, obj);
  assert.equal(zlib.gunzipSync(fs.readFileSync(f)).toString(), JSON.stringify(obj));
});

test('state：新格式寫出再讀回完全相同（含順序）；舊格式也讀得到', async () => {
  const dir = tmp(), f = path.join(dir, 'state.jsonl.gz'), old = path.join(dir, 'state.json');
  await writeState(f, sample());
  const back = readState(f, () => null);
  assert.deepEqual(back, sample());
  assert.deepEqual(Object.keys(back.videos), ['v1', 'v2']);
  fs.writeFileSync(old, JSON.stringify(sample()));
  assert.deepEqual(readState(old, () => null), sample());
});

test('state 不存在才從頭開始；壞掉、截斷或少筆就中止，不會當成空白', async () => {
  const dir = tmp(), f = path.join(dir, 'state.json'), gz = path.join(dir, 'state.jsonl.gz');
  assert.deepEqual(readState(f, () => ({ fresh: true })), { fresh: true });
  for (const bad of ['{"videos":{"a":', '', '{}', '<html>404</html>']) {
    fs.writeFileSync(f, bad);
    assert.throws(() => readState(f, () => ({})), /無法讀取/);
  }
  await writeState(gz, sample());
  const full = fs.readFileSync(gz);
  fs.writeFileSync(gz, full.subarray(0, full.length - 20));
  assert.throws(() => readState(gz, () => ({})), /無法讀取/);
  const lines = zlib.gunzipSync(full).toString().trimEnd().split('\n');
  fs.writeFileSync(gz, zlib.gzipSync(lines.slice(0, -1).join('\n')));
  assert.throws(() => readState(gz, () => ({})), /應有 2 筆/);
});

test('通用字當劇名（同名太多）不互相標示，資料量不會平方成長', () => {
  const make = (n) => {
    const state = { channels: {}, playlists: {}, videos: {} };
    for (let i = 0; i < n; i++) {
      state.channels[`c${i}`] = { id: `c${i}`, title: `短剧频道${i}` };
      state.videos[`v${i}`] = { id: `v${i}`, channelId: `c${i}`, title: '《异种现形》第1集', description: '', tags: [], duration: 600, views: 1, publishedAt: '2026-12-01T00:00:00Z' };
    }
    return assemble(state, {}).series;
  };
  const few = make(MAX_SAME_TITLE), many = make(MAX_SAME_TITLE + 1);
  assert.ok(few.length === MAX_SAME_TITLE && few.every((s) => s.alt.length === MAX_SAME_TITLE - 1));
  assert.ok(many.length === MAX_SAME_TITLE + 1 && many.every((s) => !s.alt));
});
