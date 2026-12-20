// 頻道清單：repo 裡 channels/ 資料夾的檔案。
//   channels/*.txt  每行一個頻道：頻道 ID（UC…）、頻道網址、或 @代號；# 之後是註解
//   channels/*.csv  Google Takeout 匯出的 subscriptions.csv（欄位：頻道 ID、網址、標題；欄名可為中文或英文）
// 只讀檔案，不連網。@代號會在更新時用 channels.list（1 unit）查一次並記住。
import fs from 'node:fs';
import path from 'node:path';

const ID_RE = /\b(UC[\w-]{22})\b/;
const HANDLE_RE = /(?:^|youtube\.com\/|\s)(@[\p{L}\p{N}._·-]{2,100})/u;

/** 把一段文字（ID、網址、@代號）轉成 { id } 或 { handle }；看不懂回傳 null */
export function parseChannelRef(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  const id = s.match(ID_RE);
  if (id) return { id: id[1] };
  let decoded = s;
  try { decoded = decodeURIComponent(s); } catch {}
  const h = decoded.match(HANDLE_RE);
  if (h) return { handle: h[1].replace(/[/?#].*$/, '') };
  return null;
}

/** 解析 CSV（支援引號、逗號、換行在引號內） */
export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  const t = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"' && t[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

/** Takeout subscriptions.csv → [{ id, title }] */
export function parseSubscriptionsCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const hasHeader = !rows[0].some((c) => ID_RE.test(c));
  const titleCol = hasHeader ? head.findIndex((h) => /title|標題|标题|名稱|名称/.test(h)) : -1;
  const out = [];
  for (const r of hasHeader ? rows.slice(1) : rows) {
    const cell = r.find((c) => ID_RE.test(c));
    if (!cell) continue;
    const title = (titleCol >= 0 ? r[titleCol] : r[2] ?? '').trim();
    out.push({ id: cell.match(ID_RE)[1], title });
  }
  return out;
}

/** 純文字清單 → [{ id } | { handle }, note] */
export function parseChannelText(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const [body, ...rest] = line.split('#');
    const ref = parseChannelRef(body);
    if (ref) out.push({ ...ref, title: rest.join('#').trim() });
  }
  return out;
}

/** 讀整個 channels/ 資料夾，回傳去重後的清單 [{ id?, handle?, title, source }] */
export function loadChannelList(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  const seen = new Set();
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const ext = path.extname(name).toLowerCase();
    if (ext !== '.csv' && ext !== '.txt') continue;
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    const list = ext === '.csv' ? parseSubscriptionsCsv(text) : parseChannelText(text);
    for (const c of list) {
      const key = c.id ?? c.handle.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ ...c, source: name });
    }
  }
  return out;
}
