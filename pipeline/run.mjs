#!/usr/bin/env node
// 命令列入口。
//   node pipeline/run.mjs --out dist                  正式：需要環境變數 YT_API_KEY
//   node pipeline/run.mjs --out dist --offline        不呼叫 API，只用上一次的 state 重組目錄
//   node pipeline/run.mjs --out dist --mock           用虛構資料示範，不連網
// 其他選項：--state <path>（上一次的狀態檔，新舊格式都可以；預設 <out>/data/state.jsonl.gz，沒有就用舊的 state.json）
//           --config <path>（預設 seeds.json）  --budget <units>（本次最多用多少；不會超過每日預算扣掉今天已用的）
//           --channels <dir>（頻道清單資料夾，預設 channels/）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { YouTube, Quota } from './youtube.mjs';
import { update, emptyState, budgetForRun } from './update.mjs';
import { loadChannelList } from './channels.mjs';
import { assemble } from './assemble.mjs';
import { t2sMap } from './text.mjs';
import { GENRES } from './classify.mjs';
import { mockFetch } from './mock.mjs';
import { hash } from './text.mjs';
import { buildShards } from './shards.mjs';
import { writeJsonGz, writeState, readState } from './files.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 縮小輸出：搜尋字串改由前端計算、說明去掉 #標籤並截短、單集作品不重複存標題 */
function compact(s) {
  const { q, ...rest } = s;
  rest.desc = (s.desc ?? '').replace(/#[^\s#]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!rest.desc) delete rest.desc;
  if (!rest.alt) delete rest.alt;
  if (rest.titleHant === rest.title) delete rest.titleHant;
  rest.episodes = s.episodes.map((e) => {
    const o = { v: e.v, d: e.d, p: e.p?.slice(0, 10) };
    if (e.n != null) o.n = e.n;
    if (s.episodes.length > 1) o.t = e.t;
    return o;
  });
  return rest;
}

function parseArgs(argv) {
  const a = { out: 'dist', offline: false, mock: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--offline') a.offline = true;
    else if (k === '--mock') a.mock = true;
    else if (k.startsWith('--')) a[k.slice(2)] = argv[++i];
  }
  return a;
}

function readJson(p, fallback) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const out = path.resolve(args.out);
  const config = readJson(path.resolve(args.config ?? path.join(ROOT, 'seeds.json')), null);
  if (!config) throw new Error('讀不到設定檔 seeds.json');
  const stateFile = path.join(out, 'data', 'state.jsonl.gz');
  const oldStateFile = path.join(out, 'data', 'state.json'); // 2026-12-26 以前的格式
  const statePath = path.resolve(args.state ?? (fs.existsSync(stateFile) ? stateFile : oldStateFile));
  const state = args.mock ? emptyState() : readState(statePath, emptyState);
  const mode = args.mock ? 'mock' : args.offline ? 'offline' : 'online';
  const now = mode === 'mock' ? Date.parse('2026-12-01T12:00:00Z') : Date.now();
  const { budget, usedToday, day } = budgetForRun(state, config, now, args.budget);
  const quota = new Quota(budget);
  const channelList = loadChannelList(path.resolve(args.channels ?? path.join(ROOT, 'channels')));
  let summary = null;

  console.log(`模式：${mode}；上次執行：${state.lastRun ?? '（無）'}；本次可用額度：${budget} units（${day} 太平洋時間已用 ${usedToday}）；頻道清單 ${channelList.length} 個`);
  if (mode !== 'offline') {
    const key = mode === 'mock' ? 'MOCK' : process.env.YT_API_KEY;
    if (!key) {
      console.error('找不到環境變數 YT_API_KEY。請先設定（見 README.md），或改用 --mock / --offline。');
      process.exitCode = 2;
      return;
    }
    const fetchImpl = mode === 'mock' ? mockFetch() : globalThis.fetch;
    const yt = new YouTube({ key, quota, fetchImpl, retry: config.retry, log: args.verbose ? console.log : () => {} });
    summary = await update(state, config, { yt, fetchImpl, now, log: console.log, channelList: mode === 'mock' ? [] : channelList });
  }

  const { series, stats } = assemble(state, config);
  const generatedAt = new Date().toISOString();
  const catalog = {
    version: 1,
    generatedAt,
    source: 'YouTube Data API v3',
    demo: mode === 'mock',
    genres: GENRES.map(([name]) => name),
    series: series.map(compact),
  };
  const meta = { generatedAt, mode, quotaUsed: quota.used, quotaBudget: budget, quotaToday: state.quotaDay ?? null, calls: quota.calls, bySteps: quota.bySteps, summary, stats: { ...stats, trackedChannels: Object.values(state.channels).filter((c) => c.tracked).length, listedChannels: channelList.length } };

  // 輸出：網站檔案 + 資料
  copyDir(path.join(ROOT, 'web'), out);
  // 為 app.js／style.css 加上內容版本號，避免手機瀏覽器用到舊快取
  const ver = hash(fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8') + fs.readFileSync(path.join(ROOT, 'web', 'style.css'), 'utf8'));
  const indexPath = path.join(out, 'index.html');
  fs.writeFileSync(indexPath, fs.readFileSync(indexPath, 'utf8').replace('href="style.css"', `href="style.css?v=${ver}"`).replace('src="app.js"', `src="app.js?v=${ver}"`));
  fs.mkdirSync(path.join(out, 'data'), { recursive: true });
  // 完整目錄（給其他程式用；網頁不再載入它）
  await writeJsonGz(path.join(out, 'data', 'catalog.json.gz'), catalog);
  fs.rmSync(path.join(out, 'data', 'catalog.json'), { force: true });
  // 網頁用的分片：首屏 top.json → 索引 index.json → 搜尋 search.json → 詳情 d/<n>.json
  fs.rmSync(path.join(out, 'data', 'd'), { recursive: true, force: true });
  fs.mkdirSync(path.join(out, 'data', 'd'), { recursive: true });
  const { files, ver: dataVer } = buildShards(catalog);
  for (const [rel, obj] of Object.entries(files)) fs.writeFileSync(path.join(out, rel), JSON.stringify(obj));
  meta.dataVer = dataVer;
  fs.writeFileSync(path.join(out, 'data', 'meta.json'), JSON.stringify(meta, null, 2));
  await writeState(stateFile, state);
  fs.rmSync(oldStateFile, { force: true }); // 新檔已寫好並核對過，舊格式不再重複存放
  fs.writeFileSync(path.join(out, 't2s.json'), JSON.stringify(Object.fromEntries(t2sMap())));

  console.log(`完成：${stats.series} 部劇、${stats.episodes} 集、${stats.channels} 個頻道（已知影片 ${stats.videosKnown}）`);
  console.log(`配額用量：${quota.used} / ${budget} units ${JSON.stringify(quota.calls)}`);
  console.log(`各步驟用量：${JSON.stringify(quota.bySteps)}`);
  if (summary) console.log(`摘要：${JSON.stringify(summary)}`);
  if (summary?.stoppedByOutage && process.env.GITHUB_ACTIONS) console.log('::warning::YouTube 暫時無法使用，這次提早結束；已抓到的資料有保留，其餘下次再補');
  return { catalog, meta, state };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`執行失敗：${e.stack ?? e.message}`);
    process.exitCode = 1;
  });
}
