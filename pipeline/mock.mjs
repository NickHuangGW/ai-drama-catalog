// 假的 YouTube API（只供示範與測試，不連網、不耗配額）。所有內容都是虛構的示範資料。
const DAY = 86400000;
const BASE_TIME = Date.parse('2026-12-01T12:00:00Z');

function vid(id, channelId, title, { min = 3, daysAgo = 1, views = 1000, desc = '', age = false, lang = null } = {}) {
  return {
    id,
    snippet: {
      channelId,
      title,
      description: desc,
      publishedAt: new Date(BASE_TIME - daysAgo * DAY).toISOString(),
      defaultAudioLanguage: lang ?? undefined,
      tags: [],
    },
    contentDetails: { duration: `PT${Math.floor(min)}M${Math.round((min % 1) * 60)}S`, ...(age ? { contentRating: { ytRating: 'ytAgeRestricted' } } : {}) },
    statistics: { viewCount: String(views), likeCount: String(Math.round(views / 50)) },
  };
}

export function mockData() {
  const channels = [
    { id: 'UCmockA00000000000000001', title: '示範AI短劇工坊', description: '示範用虛構頻道：每日更新 AI 短劇', uploads: 'UUmockA' },
    { id: 'UCmockB00000000000000002', title: '幻夢動畫社（示範）', description: 'AI动态漫 每日更新（虚构示范）', uploads: 'UUmockB' },
    { id: 'UCmockC00000000000000003', title: '生活小日常（示範）', description: 'vlog', uploads: 'UUmockC' },
    { id: 'UCmockD00000000000000004', title: 'Dream Reels (demo)', description: 'AI drama channel (fictional demo)', uploads: 'UUmockD' },
  ];
  const A = channels[0].id, B = channels[1].id, C = channels[2].id, D = channels[3].id;
  const videos = [];
  // A：播放清單型劇
  for (let i = 1; i <= 6; i++) videos.push(vid(`mA_ep${i}`, A, `【AI短劇】《霸總的復仇》第${i}集｜離婚後他後悔了`, { min: 2.5, daysAgo: 10 - i, views: 50000 - i * 3000, desc: '豪門總裁 復仇逆襲 AI 短劇（示範）' }));
  for (let i = 1; i <= 3; i++) videos.push(vid(`mA_sh${i}`, A, `AI微短劇 《重生之千金歸來》 EP${i}`, { min: 1.5, daysAgo: 5 - i, views: 8000 }));
  videos.push(vid('mA_tut', A, 'AI短劇怎麼做？Kling 教學', { min: 12, daysAgo: 3, views: 20000 }));
  videos.push(vid('mA_tr', A, '【AI短劇】霸總的復仇 預告', { min: 0.5, daysAgo: 11 }));
  // B：標題分組型與合輯
  for (let i = 1; i <= 4; i++) videos.push(vid(`mB_x${i}`, B, `AI漫剧《修仙归来》第${['一', '二', '三', '四'][i - 1]}集`, { min: 6, daysAgo: 20 - i, views: 120000, desc: '修仙 玄幻 动态漫' }));
  videos.push(vid('mB_full', B, '《逆天邪神》全集 一口气看完 AI动态漫', { min: 95, daysAgo: 30, views: 900000, desc: '玄幻 修真' }));
  videos.push(vid('mB_h1', B, 'AI短剧《午夜凶宅》第1集', { min: 4, daysAgo: 2, views: 3000, age: true, desc: '恐怖 惊悚' }));
  videos.push(vid('mB_h2', B, 'AI短剧《午夜凶宅》第2集', { min: 4, daysAgo: 1, views: 2500, age: true, desc: '恐怖 惊悚' }));
  // C：非劇情
  videos.push(vid('mC_vlog', C, 'AI生成 我的日常vlog', { min: 8, daysAgo: 4 }));
  // D：英文（預設語言設定會排除）
  for (let i = 1; i <= 2; i++) videos.push(vid(`mD_${i}`, D, `Shadow Queen Ep ${i} | AI Drama`, { min: 3, daysAgo: 6, lang: 'en' }));

  const playlists = [
    { id: 'PLmockA_revenge', channelId: A, title: '【AI短劇】霸總的復仇 全集', items: ['mA_ep1', 'mA_ep2', 'mA_ep3', 'mA_ep4', 'mA_ep5', 'mA_ep6'] },
    { id: 'PLmockA_tut', channelId: A, title: 'AI 教學', items: ['mA_tut'] },
  ];
  const uploads = {};
  for (const c of channels) uploads[c.uploads] = videos.filter((v) => v.snippet.channelId === c.id).map((v) => v.id);
  return { channels, videos, playlists, uploads };
}

function json(body, status = 200) {
  return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
}

/** 回傳一個模擬 fetch，只回應 YouTube API 與 RSS 的網址 */
export function mockFetch(data = mockData()) {
  const byVid = new Map(data.videos.map((v) => [v.id, v]));
  return async (url) => {
    const u = new URL(url);
    const p = u.searchParams;
    if (u.hostname === 'www.youtube.com' && u.pathname === '/feeds/videos.xml') {
      const ch = data.channels.find((c) => c.id === p.get('channel_id'));
      const ids = ch ? data.uploads[ch.uploads] ?? [] : [];
      const xml = `<feed>${ids.slice(0, 15).map((id) => `<entry><yt:videoId>${id}</yt:videoId></entry>`).join('')}</feed>`;
      return { ok: true, status: 200, text: async () => xml };
    }
    const method = u.pathname.split('/').pop();
    switch (method) {
      case 'search':
        return json({ items: data.videos.map((v) => ({ id: { videoId: v.id }, snippet: { channelId: v.snippet.channelId } })) });
      case 'videos':
        return json({ items: p.get('id').split(',').map((id) => byVid.get(id)).filter(Boolean) });
      case 'channels':
        return json({
          items: (p.get('forHandle') ? [p.get('forHandle') === '@demoA' ? data.channels[0].id : 'none'] : p.get('id').split(',')).map((id) => data.channels.find((c) => c.id === id)).filter(Boolean).map((c) => ({
            id: c.id,
            snippet: { title: c.title, description: c.description, thumbnails: { default: { url: '' } } },
            statistics: { subscriberCount: '1000' },
            contentDetails: { relatedPlaylists: { uploads: c.uploads } },
          })),
        });
      case 'playlists':
        return json({
          items: data.playlists.filter((pl) => pl.channelId === p.get('channelId')).map((pl) => ({
            id: pl.id, snippet: { title: pl.title }, contentDetails: { itemCount: pl.items.length },
          })),
        });
      case 'playlistItems': {
        const id = p.get('playlistId');
        const ids = data.playlists.find((pl) => pl.id === id)?.items ?? data.uploads[id] ?? [];
        return json({ items: ids.map((v) => ({ contentDetails: { videoId: v } })) });
      }
      default:
        return json({ error: { message: 'unknown' } }, 404);
    }
  };
}
