#!/usr/bin/env node
// 頻道清單小工具（不連網、不需要 API Key）
//   node scripts/channels.mjs                 列出 channels/ 解析到的頻道
//   node scripts/channels.mjs add <網址|ID|@代號> [...]   加到 channels/manual.txt
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadChannelList, parseChannelRef } from '../pipeline/channels.mjs';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'channels');
const [cmd, ...rest] = process.argv.slice(2);

if (cmd === 'add') {
  const file = path.join(DIR, 'manual.txt');
  const have = new Set(loadChannelList(DIR).map((c) => c.id ?? c.handle.toLowerCase()));
  const lines = [];
  for (const arg of rest) {
    const ref = parseChannelRef(arg);
    if (!ref) { console.error(`看不懂：${arg}`); process.exitCode = 1; continue; }
    const key = ref.id ?? ref.handle.toLowerCase();
    if (have.has(key)) { console.log(`已在清單：${arg}`); continue; }
    have.add(key);
    lines.push(ref.id ?? ref.handle);
  }
  if (lines.length) {
    fs.mkdirSync(DIR, { recursive: true });
    const prev = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    fs.writeFileSync(file, prev + (prev && !prev.endsWith('\n') ? '\n' : '') + lines.join('\n') + '\n');
    console.log(`已加入 ${lines.length} 個頻道到 channels/manual.txt`);
  }
} else {
  const list = loadChannelList(DIR);
  const bySrc = {};
  for (const c of list) bySrc[c.source] = (bySrc[c.source] ?? 0) + 1;
  console.log(`channels/ 共 ${list.length} 個頻道`, bySrc);
  for (const c of list.slice(0, 50)) console.log(`  ${c.id ?? c.handle}  ${c.title ?? ''}`);
  if (list.length > 50) console.log(`  …另外 ${list.length - 50} 個`);
}
