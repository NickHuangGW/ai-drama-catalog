// 把目錄拆成手機好載入的小檔：
//   data/top.json        首頁第一屏（最近更新＋最熱門各一批），幾十 KB，先顯示
//   data/index.json      全部劇的列表欄位（劇名、頻道、標籤、時間…），背景載入後可篩選、排序、搜尋
//   data/search.json     搜尋補充：每部劇前幾集標題折疊後的文字，與 index.json 同順序，第一次搜尋時才載入
//   （索引省略：avgDuration＝duration÷epCount；thumb 與 id 重複時留空；publishedAt 只到日期）
//   data/d/<n>.json      詳情分片：說明、播放清單、集數列表、同名作品，進入劇集頁才載入
// 檔名不變；內容版本 ver 寫在 index/top 裡，其餘檔案以 ?v=ver 取用，舊快取自然失效。
import { fold, hash } from './text.mjs';

export const INDEX_COLS = ['id', 'title', 'titleHant', 'ch', 'thumb', 'lang', 'type', 'ai', 'tags', 'epCount', 'duration', 'views', 'publishedAt', 'updatedAt', 'ageRestricted'];

const minute = (t) => (t ? String(t).slice(0, 16) : '');
// 列表卡片只顯示兩行，劇名在索引裡截短；完整劇名放在詳情分片，搜尋用 search.json
export const TITLE_MAX = 28;
const cut = (t) => { const a = [...String(t ?? '')]; return a.length > TITLE_MAX ? a.slice(0, TITLE_MAX - 1).join('') + '…' : a.join(''); };
const isCut = (t) => [...String(t ?? '')].length > TITLE_MAX;

/** id → 分片編號（前端用同一個函式） */
export function shardOf(id, n) {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return h % n;
}

/** catalog（compact 後的 series）→ { files: { 相對路徑: 物件 }, ver } */
export function buildShards(catalog, { perShard = 250, topN = 150 } = {}) {
  const series = catalog.series;
  const ver = hash(catalog.generatedAt + ':' + series.length).slice(0, 8);
  const shards = Math.max(1, Math.ceil(series.length / perShard));
  const genreIdx = new Map(catalog.genres.map((g, i) => [g, i]));
  const chIdx = new Map();
  const channels = [];
  const rowOf = (s) => {
    if (!chIdx.has(s.channel.id)) { chIdx.set(s.channel.id, channels.length); channels.push([s.channel.id, s.channel.title]); }
    return [
      s.id, cut(s.title), s.titleHant && s.titleHant !== s.title ? cut(s.titleHant) : '', chIdx.get(s.channel.id), s.id === `v_${s.thumb}` ? '' : s.thumb, s.lang, s.type,
      s.ai ? 1 : 0, (s.tags ?? []).map((t) => genreIdx.get(t)).filter((x) => x != null), s.epCount, s.duration, s.views,
      String(s.publishedAt ?? '').slice(0, 10), minute(s.updatedAt), s.ageRestricted ? 1 : 0,
    ];
  };
  const head = { version: 2, ver, generatedAt: catalog.generatedAt, demo: !!catalog.demo, genres: catalog.genres, shards, cols: INDEX_COLS };
  const rows = series.map(rowOf);
  const index = { ...head, total: series.length, channels, rows };

  // 首頁第一屏：最近更新與最熱門各 topN 部（只含年齡限制以外的）
  const pick = new Set();
  const ok = series.filter((s) => !s.ageRestricted);
  [...ok].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, topN).forEach((s) => pick.add(s));
  [...ok].sort((a, b) => b.views - a.views).slice(0, topN).forEach((s) => pick.add(s));
  const topCh = [], topChIdx = new Map();
  const topRows = [...pick].map((s) => {
    const r = rowOf(s);
    const [cid, ctitle] = channels[r[3]];
    if (!topChIdx.has(cid)) { topChIdx.set(cid, topCh.length); topCh.push([cid, ctitle]); }
    r[3] = topChIdx.get(cid);
    return r;
  });
  const top = { ...head, total: series.length, partial: true, channels: topCh, rows: topRows };

  // 搜尋補充：被截短的完整劇名＋前 3 集標題（去掉 #標籤）中，劇名以外的文字
  const search = {
    ver,
    q: series.map((s) => {
      const full = isCut(s.title) ? fold(s.title) : '';
      if (!s.episodes || s.episodes.length < 2) return full;
      const base = fold(s.title);
      const extra = fold(s.episodes.slice(0, 3).map((e) => (e.t ?? '').replace(/#[^\s#]+/g, ' ')).join(' '));
      return [full, ...extra.split(' ').filter((w) => w && !base.includes(w))].filter(Boolean).join(' ');
    }),
  };

  const details = Array.from({ length: shards }, () => ({}));
  for (const s of series) {
    const d = { episodes: s.episodes };
    if (isCut(s.title)) d.title = s.title;
    if (s.titleHant && s.titleHant !== s.title && isCut(s.titleHant)) d.titleHant = s.titleHant;
    if (s.desc) d.desc = s.desc;
    if (s.playlistId) d.playlistId = s.playlistId;
    if (s.alt?.length) d.alt = s.alt;
    details[shardOf(s.id, shards)][s.id] = d;
  }
  const files = { 'data/index.json': index, 'data/top.json': top, 'data/search.json': search };
  details.forEach((d, i) => (files[`data/d/${i}.json`] = { ver, series: d }));
  return { files, ver, shards };
}
