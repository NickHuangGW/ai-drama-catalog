// 文字處理：簡繁折疊、語言判斷、劇名與集數解析。
// 搜尋用的「折疊」一律以「逐字」轉成簡體＋小寫＋NFKC，前端用同一份字表（web/t2s.json），兩邊結果一致。
import * as OpenCC from 'opencc-js';

const phraseToHant = OpenCC.Converter({ from: 'cn', to: 'tw' });

function buildCharMap(converter) {
  const chars = [];
  const ranges = [[0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xf900, 0xfaff]];
  for (const [a, b] of ranges) for (let c = a; c <= b; c++) chars.push(String.fromCodePoint(c));
  // 用換行分隔，避免詞組轉換跨字生效，得到純逐字對照
  const out = converter(chars.join('\n')).split('\n');
  const map = new Map();
  if (out.length !== chars.length) throw new Error('char map length mismatch');
  for (let i = 0; i < chars.length; i++) {
    if (out[i] !== chars[i] && [...out[i]].length === 1) map.set(chars[i], out[i]);
  }
  return map;
}

let _t2s, _s2t;
export function t2sMap() {
  return (_t2s ??= buildCharMap(OpenCC.Converter({ from: 'tw', to: 'cn' })));
}
export function s2tMap() {
  return (_s2t ??= buildCharMap(OpenCC.Converter({ from: 'cn', to: 'tw' })));
}

/** 搜尋用折疊：NFKC（全形→半形）、逐字轉簡體、小寫、壓縮空白 */
export function fold(s) {
  const m = t2sMap();
  let out = '';
  for (const ch of String(s ?? '').normalize('NFKC')) out += m.get(ch) ?? ch;
  return out.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** 顯示用：轉成繁體（台灣字形） */
export function toHant(s) {
  return phraseToHant(String(s ?? ''));
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/u;
const KANA = /[\u3040-\u30ff]/u;
const HANGUL = /[\uac00-\ud7af]/u;

/**
 * 判斷語言。回傳 'zh-Hant' | 'zh-Hans' | 'zh' | 'ja' | 'ko' | 'en' | 'other'
 * hints：YouTube 的 defaultAudioLanguage / defaultLanguage
 */
export function detectLang(text, hints = []) {
  const t = String(text ?? '');
  for (const h of hints) {
    if (!h) continue;
    const v = h.toLowerCase();
    if (/^zh-(tw|hk|mo|hant)/.test(v)) return 'zh-Hant';
    if (/^zh-(cn|sg|hans)/.test(v)) return 'zh-Hans';
    if (v === 'ja' || v.startsWith('ja-')) return 'ja';
    if (v === 'ko' || v.startsWith('ko-')) return 'ko';
    if (v === 'zh') break; // 太籠統，交給字形判斷
    if (/^[a-z]{2}(-|$)/.test(v) && !CJK.test(t)) return v.startsWith('en') ? 'en' : 'other';
  }
  if (KANA.test(t)) return 'ja';
  if (HANGUL.test(t)) return 'ko';
  let cjk = 0, trad = 0, simp = 0;
  const ts = t2sMap(), st = s2tMap();
  for (const ch of t) {
    if (!CJK.test(ch)) continue;
    cjk++;
    if (ts.has(ch)) trad++;
    if (st.has(ch)) simp++;
  }
  if (cjk >= 2) {
    if (trad > simp) return 'zh-Hant';
    if (simp > trad) return 'zh-Hans';
    return 'zh';
  }
  if (/[a-z]{3,}/i.test(t)) return 'en';
  return 'other';
}

const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNIT = { 十: 10, 百: 100, 千: 1000 };

/** 中文數字或阿拉伯數字 → 整數；無法解析回傳 null */
export function parseNumber(s) {
  const str = String(s).normalize('NFKC').trim();
  if (/^\d+$/.test(str)) return parseInt(str, 10);
  let total = 0, cur = 0, seen = false;
  for (const ch of str) {
    if (ch in CN_DIGIT) { cur = CN_DIGIT[ch]; seen = true; }
    else if (ch in CN_UNIT) { total += (cur || 1) * CN_UNIT[ch]; cur = 0; seen = true; }
    else return null;
  }
  return seen ? total + cur : null;
}

const NUM = '([0-9]{1,4}|[零〇一二三四五六七八九十百千两兩]{1,6})';
const EP_PATTERNS = [
  new RegExp(`第\\s*${NUM}\\s*[集话話章回]`),
  new RegExp(`(?:^|[^a-z])(?:ep|episode|e|part|pt)\\s*\\.?\\s*#?\\s*${NUM}(?![0-9])`, 'i'),
  /[(（]\s*([0-9]{1,4})\s*\/\s*[0-9]{1,4}\s*[)）]/,
  new RegExp(`${NUM}\\s*集(?!合)`),
  /(?:^|\s)#([0-9]{1,4})(?![0-9])/,
];

// 標題裡常見、但不屬於劇名的字詞（以「折疊後簡體」比對，也比對原文）
const NOISE_WORDS = [
  'ai短剧', 'ai微短剧', 'ai漫剧', 'ai动态漫', 'ai动画', 'ai剧场', 'ai连续剧', 'aigc短剧', 'ai电影', 'ai drama',
  'ai短片', 'ai', '短剧', '微短剧', '漫剧', '动态漫', '全集', '完整版', '一口气看完', '大结局', '合集', '高清', '热播', '爆款',
  'full movie', 'full episodes', 'full episode', 'complete series', 'english sub', 'eng sub', '中字', '中文字幕', '新剧', '最新',
];

const BRACKET_RE = /[《【\[「『〈]([^》】\]」』〉]{1,40})[》】\]」』〉]/g;

/** 去掉 emoji、hashtag、雜訊詞 */
function stripNoise(s) {
  let t = s.replace(/#[^\s#]+/g, ' ').replace(/[\p{Extended_Pictographic}\uFE0F]/gu, ' ');
  return t;
}

function isNoiseOnly(name) {
  let f = fold(name).replace(/[\s\p{P}\p{S}]/gu, '');
  for (const w of NOISE_WORDS) f = f.split(w.replace(/\s/g, '')).join('');
  return f.length === 0;
}

/**
 * 從影片標題解析劇名與集數。
 * 回傳 { name, episode }；episode 可能為 null；name 可能為 ''。
 */
export function parseTitle(title) {
  const raw = String(title ?? '').normalize('NFKC');
  let episode = null;
  let epIndex = -1;
  // 集數範圍（第1~969集、全80集）代表合輯，不是單一集數
  const range = raw.match(/第?\s*\d{1,4}\s*[~～\-－—至到]\s*\d{1,4}\s*集|全\s*\d{1,4}\s*集/);
  if (range) epIndex = range.index;
  for (const re of range ? [] : EP_PATTERNS) {
    const m = raw.match(re);
    if (m) {
      const n = parseNumber(m[1]);
      if (n !== null && n > 0 && n < 5000) { episode = n; epIndex = m.index; break; }
    }
  }

  // 1. 書名號／括號中的劇名優先（跳過只是標籤的【AI短劇】）
  for (const m of raw.matchAll(BRACKET_RE)) {
    const inner = m[1].trim();
    if (!isNoiseOnly(inner) && !/^(第|ep|episode)/i.test(inner) && parseNumber(inner) === null) {
      return { name: cleanName(inner), episode };
    }
  }

  // 2. 否則取集數標記之前的部分；沒有集數就取第一段
  let base = epIndex > 0 ? raw.slice(0, epIndex) : raw;
  base = stripNoise(base).replace(BRACKET_RE, ' ');
  const segs = base.split(/\s*[|｜/／]\s*|\s+[-–—]\s+/).map((x) => x.trim()).filter(Boolean);
  const pick = segs.find((x) => !isNoiseOnly(x)) ?? '';
  return { name: cleanName(pick), episode };
}

function cleanName(s) {
  let t = stripNoise(s);
  // 移除雜訊詞（不分大小寫、繁簡）
  for (const w of NOISE_WORDS) {
    if (w === 'ai') continue;
    const re = new RegExp(escapeRe(w).replace(/\\ /g, '\\s*'), 'ig');
    t = t.replace(re, ' ');
    // 也處理繁體寫法
    const hant = toHant(w);
    if (hant !== w) t = t.replace(new RegExp(escapeRe(hant), 'ig'), ' ');
  }
  t = t.replace(/(^|\s)AI(?=\s|$|[\u3400-\u9fff])/g, ' ');
  t = t.replace(/[【】\[\]《》「」『』()（）]/g, ' ');
  return t.replace(/^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu, '').replace(/\s+/g, ' ').trim();
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 劇名比對用的 key：折疊後只留字母、數字、漢字 */
export function seriesKey(name) {
  return fold(name).replace(/[^\p{L}\p{N}]/gu, '');
}

/** ISO 8601 duration（PT1H2M3S）→ 秒 */
export function parseDuration(iso) {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(iso ?? ''));
  if (!m) return 0;
  const [, d, h, mi, s] = m.map((x) => parseInt(x ?? '0', 10));
  return d * 86400 + h * 3600 + mi * 60 + s;
}

/** 簡單的字串雜湊（產生穩定 id 用） */
export function hash(s) {
  let h = 2166136261;
  for (const ch of String(s)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}
