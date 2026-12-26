// 把 state（頻道／播放清單／影片）組成目錄：劇 → 集。
import { classifyVideo, isDramaPlaylist, genreTags, AI_RE } from './classify.mjs';
import { fold, toHant, detectLang, parseTitle, seriesKey, hash } from './text.mjs';


// 同名作品超過這個數量，代表「劇名」其實是 FULL、爆剧 這類通用字，不是同一部劇，不互相標示。
// 每部都要列出其他全部，資料量是數量的平方：2026-12-26 就因此超過 Node 單一字串上限而更新失敗。
export const MAX_SAME_TITLE = 30;

/** 每個頻道：已知影片中標題含 AI 的比例 */
export function channelAiRatios(state) {
  const counts = {};
  for (const v of Object.values(state.videos)) {
    const c = (counts[v.channelId] ??= { n: 0, ai: 0 });
    c.n++;
    if (AI_RE.test(fold(v.title))) c.ai++;
  }
  // 加上已修剪掉的影片統計（prune 時累計在 channel.stats）
  for (const ch of Object.values(state.channels ?? {})) {
    if (!ch.stats) continue;
    const c = (counts[ch.id] ??= { n: 0, ai: 0 });
    c.n += ch.stats.n;
    c.ai += ch.stats.ai;
  }
  const out = {};
  for (const [id, c] of Object.entries(counts)) out[id] = c.n >= 3 ? c.ai / c.n : 0;
  return out;
}

/** 對全部影片分類（播放清單判定之後會再以 inDramaPlaylist 重算一次） */
export function classifyAll(state, config, dramaPlaylistVideos = new Set()) {
  const ratios = channelAiRatios(state);
  const out = {};
  for (const v of Object.values(state.videos)) {
    const ch = state.channels[v.channelId];
    out[v.id] = classifyVideo(v, {
      channel: ch,
      channelAiRatio: ratios[v.channelId],
      seedAi: ch?.seedAi,
      inDramaPlaylist: dramaPlaylistVideos.has(v.id),
      blockedChannels: config.blockedChannels,
      blockedWords: config.blockedWords,
      aiImpliedWords: config.aiImpliedWords,
      requireAI: config.requireAI === true,
    });
  }
  return out;
}

function langOf(videos) {
  const votes = {};
  for (const v of videos) {
    const l = detectLang(`${v.title} ${(v.description ?? '').slice(0, 120)}`, [v.audioLang, v.defaultLang]);
    votes[l] = (votes[l] ?? 0) + 1;
  }
  const best = Object.entries(votes).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'other';
  return best;
}

function typeOf(eps, compilation) {
  if (compilation) return 'compilation';
  if (eps.length === 1 && eps[0].d >= 20 * 60) return 'compilation'; // 整部劇放在一支影片
  return eps.length >= 2 ? 'series' : 'single';
}

function makeSeries({ id, name, channel, videos, playlistId, compilation, ai }) {
  const eps = videos.map((v, i) => ({
    v: v.id,
    n: parseTitle(v.title).episode ?? (playlistId ? i + 1 : null),
    t: v.title,
    d: v.duration ?? 0,
    p: v.publishedAt,
  }));
  if (!playlistId) eps.sort((a, b) => (a.n ?? 1e9) - (b.n ?? 1e9) || String(a.p).localeCompare(String(b.p)));
  const first = videos[0];
  const lang = langOf(videos);
  // 只看劇名與集數標題：說明欄常貼一大串固定的 #標籤，會讓每部劇都被標上所有題材
  const tags = genreTags(name, ...videos.slice(0, 5).map((v) => v.title.replace(/#[^\s#]+/g, ' ')));
  const pub = videos.map((v) => v.publishedAt).filter(Boolean).sort();
  const title = name || first.title;
  return {
    id,
    title,
    titleHant: toHant(title),
    channel: { id: channel?.id ?? first.channelId, title: channel?.title ?? '' },
    lang,
    type: typeOf(eps, compilation),
    tags,
    playlistId: playlistId ?? null,
    episodes: eps,
    epCount: eps.length,
    duration: eps.reduce((s, e) => s + e.d, 0),
    avgDuration: Math.round(eps.reduce((s, e) => s + e.d, 0) / Math.max(1, eps.length)),
    views: videos.reduce((s, v) => s + (v.views ?? 0), 0),
    publishedAt: pub[0] ?? null,
    updatedAt: pub[pub.length - 1] ?? null,
    ageRestricted: videos.some((v) => v.ageRestricted),
    ai: !!ai,
    thumb: first.id,
    desc: (first.description ?? '').slice(0, 160),
  };
}

/**
 * 判斷播放清單是不是「同一部劇」：清單內影片解析出的劇名要大多相同，
 * 或大多包含清單名稱。成立時回傳 { name }，否則回傳 null。
 */
export function playlistCoherence(pl, vids) {
  const plName = parseTitle(pl.title).name || pl.title;
  const plKey = seriesKey(plName);
  const names = vids.map((v) => parseTitle(v.title).name);
  const keys = names.map(seriesKey);
  const counts = new Map();
  keys.forEach((k, i) => k.length >= 2 && counts.set(k, { n: (counts.get(k)?.n ?? 0) + 1, name: names[i] }));
  const top = [...counts.values()].sort((a, b) => b.n - a.n)[0];
  if (top && top.n / vids.length >= 0.6) return { name: top.name };
  if (plKey.length >= 2) {
    const match = vids.filter((v) => seriesKey(v.title).includes(plKey)).length;
    if (match / vids.length >= 0.6) return { name: plName };
  }
  return null;
}

/**
 * 組出目錄。config.includeLanguages 為空陣列時不過濾語言。
 * 回傳 { series, stats }
 */
export function assemble(state, config = {}) {
  // 第一輪：不考慮播放清單，判斷每支影片
  let cls = classifyAll(state, config);

  // 判斷哪些播放清單是「一部劇」
  const dramaPlaylists = [];
  const dramaPlaylistVideos = new Set();
  for (const pl of Object.values(state.playlists)) {
    const known = pl.items.filter((id) => state.videos[id]);
    const included = known.filter((id) => cls[id]?.include).length;
    if (isDramaPlaylist(pl, state.channels[pl.channelId], { known: known.length, included })) {
      dramaPlaylists.push(pl);
      known.forEach((id) => dramaPlaylistVideos.add(id));
    }
  }
  // 第二輪：清單內的影片帶 inDramaPlaylist 重新判斷
  cls = classifyAll(state, config, dramaPlaylistVideos);

  const used = new Set();
  const series = [];

  // 1. 播放清單＝一部劇（較長的清單優先，避免被短清單搶走影片）
  dramaPlaylists.sort((a, b) => b.items.length - a.items.length);
  for (const pl of dramaPlaylists) {
    const vids = pl.items
      .map((id) => state.videos[id])
      .filter((v) => v && !used.has(v.id) && cls[v.id]?.include && !cls[v.id].trailer);
    if (vids.length < 2) continue;
    const coherent = playlistCoherence(pl, vids);
    if (!coherent) continue; // 頻道的「綜合」清單（內含多部不同的劇）→ 交給下面依標題分組
    vids.forEach((v) => used.add(v.id));
    series.push(makeSeries({ id: `p_${pl.id}`, name: coherent.name, channel: state.channels[pl.channelId], videos: vids, playlistId: pl.id, ai: vids.some((v) => cls[v.id]?.isAI) }));
  }

  // 2. 其餘影片：合輯自成一部；其他依「頻道＋劇名」分組
  const groups = new Map();
  for (const v of Object.values(state.videos)) {
    const c = cls[v.id];
    if (!c?.include || c.trailer || used.has(v.id)) continue;
    if (c.compilation) {
      used.add(v.id);
      series.push(makeSeries({ id: `v_${v.id}`, name: c.parsed.name, channel: state.channels[v.channelId], videos: [v], compilation: true, ai: c.isAI }));
      continue;
    }
    const key = seriesKey(c.parsed.name);
    const gk = key.length >= 2 ? `${v.channelId}|${key}` : `${v.channelId}|v:${v.id}`;
    if (!groups.has(gk)) groups.set(gk, { name: c.parsed.name, channelId: v.channelId, videos: [] });
    groups.get(gk).videos.push(v);
  }
  for (const [gk, g] of groups) {
    g.videos.forEach((v) => used.add(v.id));
    const id = `g_${hash(gk)}`; // 穩定 id：之後集數增加也不變
    series.push(makeSeries({ id, name: g.name, channel: state.channels[g.channelId], videos: g.videos, ai: g.videos.some((v) => cls[v.id]?.isAI) }));
  }

  // 3. 語言、去重
  const langs = config.includeLanguages ?? [];
  let out = langs.length ? series.filter((s) => langs.includes(s.lang)) : series;

  const byKey = new Map();
  for (const s of out) {
    const k = seriesKey(s.title);
    if (k.length < 2) continue;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(s);
  }
  for (const list of byKey.values()) {
    if (list.length < 2 || list.length > MAX_SAME_TITLE) continue;
    for (const s of list) s.alt = list.filter((x) => x !== s).map((x) => x.id);
  }

  // 4. 搜尋字串（折疊後）
  for (const s of out) {
    s.q = fold([s.title, s.channel.title, s.tags.join(' '), s.episodes.slice(0, 3).map((e) => e.t.replace(/#[^\s#]+/g, ' ')).join(' ')].join(' '));
  }

  out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const stats = {
    series: out.length,
    episodes: out.reduce((n, s) => n + s.epCount, 0),
    channels: new Set(out.map((s) => s.channel.id)).size,
    videosKnown: Object.keys(state.videos).length,
    videosIncluded: Object.values(cls).filter((c) => c.include).length,
  };
  return { series: out, stats, classification: cls };
}
