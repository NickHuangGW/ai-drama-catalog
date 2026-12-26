// 讀寫大型資料檔。一律分段處理：整份轉成單一字串會撞到 Node 約 5.37 億字元的上限。
//   data/state.jsonl.gz    下次更新要用的狀態：gzip，第一行是標頭（含各類筆數），之後一行一筆 [類別, id, 內容]
//   data/catalog.json.gz   完整目錄（給其他程式用）：解壓後就是一般 JSON
// GitHub Pages 以存放的大小計算 1 GB 上限，所以這兩個網頁不載入的大檔用 gzip 存（無損）。
import fs from 'node:fs';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const FORMAT = 'state-lines-1';
const MAPS = ['channels', 'playlists', 'videos', 'skipped'];

/** 把許多小字串併成約 1 MB 一段 */
function* batched(parts) {
  let buf = '';
  for (const s of parts) {
    buf += s;
    if (buf.length > 1 << 20) { yield buf; buf = ''; }
  }
  if (buf) yield buf;
}

/** 接起來等同 JSON.stringify(obj)；只拆到第二層（series 的每一筆），每一段都很小 */
export function* jsonParts(v, depth = 2) {
  if (depth === 0 || v === null || typeof v !== 'object') { yield JSON.stringify(v) ?? 'null'; return; }
  const arr = Array.isArray(v);
  yield arr ? '[' : '{';
  let first = true;
  for (const [k, x] of arr ? v.entries() : Object.entries(v)) {
    if (!arr && x === undefined) continue;
    yield (first ? '' : ',') + (arr ? '' : `${JSON.stringify(k)}:`);
    first = false;
    yield* jsonParts(x, depth - 1);
  }
  yield arr ? ']' : '}';
}

function* stateParts(state) {
  const rest = { ...state };
  const counts = {};
  for (const m of MAPS) {
    if (rest[m]) counts[m] = Object.keys(rest[m]).length;
    delete rest[m];
  }
  yield `${JSON.stringify({ format: FORMAT, counts, rest })}\n`;
  for (const m of Object.keys(counts)) for (const [id, x] of Object.entries(state[m])) yield `${JSON.stringify([m, id, x])}\n`;
}

const writeGz = (file, parts) => pipeline(Readable.from(batched(parts)), zlib.createGzip({ level: 9 }), fs.createWriteStream(file));

export const writeJsonGz = (file, obj) => writeGz(file, jsonParts(obj));

/** 寫出 state，再讀回來核對筆數；不符就丟錯，讓這次更新停在部署之前 */
export async function writeState(file, state) {
  await writeGz(file, stateParts(state));
  const back = parseState(fs.readFileSync(file));
  for (const m of MAPS) {
    const a = Object.keys(state[m] ?? {}).length, b = Object.keys(back[m] ?? {}).length;
    if (a !== b) throw new Error(`state 寫出後核對不符：${m} 應有 ${a} 筆、讀回 ${b} 筆`);
  }
}

function parseState(raw) {
  const buf = raw[0] === 0x1f && raw[1] === 0x8b ? zlib.gunzipSync(raw) : raw; // 檔案不完整時 gunzip 會丟錯
  let nl = buf.indexOf(10);
  const head = nl > 0 ? JSON.parse(buf.toString('utf8', 0, nl)) : null;
  if (head?.format !== FORMAT) return JSON.parse(buf.toString('utf8')); // 舊格式：整份一個 JSON
  const state = { ...head.rest };
  for (const m of Object.keys(head.counts)) state[m] = {};
  const got = {};
  for (let at = nl + 1; at < buf.length; at = nl + 1) {
    nl = buf.indexOf(10, at);
    if (nl < 0) nl = buf.length;
    const [m, id, x] = JSON.parse(buf.toString('utf8', at, nl));
    state[m][id] = x;
    got[m] = (got[m] ?? 0) + 1;
  }
  for (const [m, n] of Object.entries(head.counts)) if ((got[m] ?? 0) !== n) throw new Error(`${m} 應有 ${n} 筆，只讀到 ${got[m] ?? 0} 筆`);
  return state;
}

/**
 * 讀上一次的 state（新舊格式都可以）。
 * 檔案不存在才從頭開始；存在但讀不了或筆數不符就中止，避免用空白或不完整的資料蓋掉現有目錄。
 */
export function readState(file, empty) {
  if (!fs.existsSync(file)) return empty();
  try {
    const s = parseState(fs.readFileSync(file));
    if (!s || typeof s !== 'object' || !s.videos || !s.channels) throw new Error('缺少 videos／channels');
    return s;
  } catch (e) {
    throw new Error(`上一次的資料存在但無法讀取，為保護現有資料先停止：${e.message}`);
  }
}
