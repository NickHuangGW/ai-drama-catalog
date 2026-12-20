// YouTube Data API v3 用戶端：只讀公開資料，記錄配額用量。
// API Key 只從參數或環境變數 YT_API_KEY 讀取，絕不寫入日誌或輸出檔。
import { parseDuration } from './text.mjs';

/** 清單／頻道已刪除、設為私人或無法存取：跳過這一筆即可，不必中止整次執行 */
export const isGone = (e) => e?.status === 404 || (e?.status === 403 && /notAccessible|forbidden/i.test(e?.reason ?? ''));

export const COSTS = { search: 100, videos: 1, channels: 1, playlists: 1, playlistItems: 1 };

export class QuotaExceeded extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'QuotaExceeded';
  }
}

export class Quota {
  constructor(limit) {
    this.limit = limit;
    this.used = 0;
    this.calls = {};
    this.step = 'other'; // 目前在哪個步驟花費（盤點用）
    this.bySteps = {};
  }
  get remaining() {
    return this.limit - this.used;
  }
  canSpend(method) {
    return this.used + COSTS[method] <= this.limit;
  }
  spend(method) {
    if (!this.canSpend(method)) throw new QuotaExceeded(`本次執行的配額上限 ${this.limit} 已用完（${method}）`);
    this.used += COSTS[method];
    this.calls[method] = (this.calls[method] ?? 0) + 1;
    this.bySteps[this.step] = (this.bySteps[this.step] ?? 0) + COSTS[method];
  }
}

const BASE = 'https://www.googleapis.com/youtube/v3/';

export class YouTube {
  constructor({ key, quota, fetchImpl = globalThis.fetch, log = () => {} }) {
    if (!key) throw new Error('缺少 YT_API_KEY');
    this.key = key;
    this.quota = quota;
    this.fetch = fetchImpl;
    this.log = log;
  }

  async call(method, params) {
    this.quota.spend(method);
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    const safeUrl = `${BASE}${method}?${qs}`; // 不含 key，可安全記錄
    qs.set('key', this.key);
    const res = await this.fetch(`${BASE}${method}?${qs}`);
    if (!res.ok) {
      let reason = '';
      try {
        const body = await res.json();
        reason = body?.error?.errors?.[0]?.reason ?? body?.error?.message ?? '';
      } catch {}
      if (res.status === 403 && /quota/i.test(reason)) {
        this.quota.used = this.quota.limit; // 之後的呼叫都會停下
        throw new QuotaExceeded(`YouTube 回報每日配額已用完（${reason}）`);
      }
      const err = new Error(`YouTube API ${method} 失敗：HTTP ${res.status} ${reason}`);
      err.status = res.status;
      err.reason = reason;
      throw err;
    }
    this.log(`  API ${method} (${COSTS[method]}u) ${safeUrl.replace(BASE, '')}`);
    return res.json();
  }

  /** search.list：回傳 [{videoId, channelId}] */
  async searchVideos({ q, order = 'date', publishedAfter, relevanceLanguage, regionCode, maxResults = 50, pageToken }) {
    const data = await this.call('search', {
      part: 'snippet', type: 'video', q, order, publishedAfter, relevanceLanguage, regionCode, maxResults, safeSearch: 'none', pageToken,
    });
    const items = (data.items ?? [])
      .filter((it) => it.id?.videoId)
      .map((it) => ({ videoId: it.id.videoId, channelId: it.snippet?.channelId }));
    items.nextPageToken = data.nextPageToken ?? null;
    return items;
  }

  /** playlistItems.list 單頁：回傳 { ids, next } */
  async playlistPage(playlistId, pageToken) {
    const data = await this.call('playlistItems', { part: 'contentDetails', playlistId, maxResults: 50, pageToken });
    return { ids: (data.items ?? []).map((it) => it.contentDetails?.videoId).filter(Boolean), next: data.nextPageToken ?? null };
  }

  /** videos.list：每次 50 支，回傳正規化後的影片物件 */
  async videos(ids) {
    const out = [];
    for (let i = 0; i < ids.length; i += 50) {
      const batch = ids.slice(i, i + 50);
      const data = await this.call('videos', { part: 'snippet,contentDetails,statistics', id: batch.join(','), maxResults: 50 });
      for (const it of data.items ?? []) out.push(normalizeVideo(it));
    }
    return out;
  }

  /** channels.list：每次 50 個 */
  async channels(ids) {
    const out = [];
    for (let i = 0; i < ids.length; i += 50) {
      const batch = ids.slice(i, i + 50);
      const data = await this.call('channels', { part: 'snippet,statistics,contentDetails', id: batch.join(','), maxResults: 50 });
      for (const it of data.items ?? []) {
        out.push({
          id: it.id,
          title: it.snippet?.title ?? '',
          description: (it.snippet?.description ?? '').slice(0, 300),
          thumb: it.snippet?.thumbnails?.default?.url ?? '',
          subs: Number(it.statistics?.subscriberCount ?? 0),
          uploads: it.contentDetails?.relatedPlaylists?.uploads ?? null,
        });
      }
    }
    return out;
  }

  /** channels.list forHandle：用 @代號 查頻道（1 unit） */
  async channelByHandle(handle) {
    const data = await this.call('channels', { part: 'snippet,statistics,contentDetails', forHandle: handle.replace(/^@?/, '@') });
    const it = data.items?.[0];
    if (!it) return null;
    return {
      id: it.id,
      title: it.snippet?.title ?? '',
      description: (it.snippet?.description ?? '').slice(0, 300),
      thumb: it.snippet?.thumbnails?.default?.url ?? '',
      subs: Number(it.statistics?.subscriberCount ?? 0),
      uploads: it.contentDetails?.relatedPlaylists?.uploads ?? null,
    };
  }

  /** playlists.list：某頻道的播放清單 */
  async channelPlaylists(channelId, maxPages = 4) {
    const out = [];
    let pageToken;
    for (let p = 0; p < maxPages; p++) {
      const data = await this.call('playlists', { part: 'snippet,contentDetails', channelId, maxResults: 50, pageToken });
      for (const it of data.items ?? []) {
        out.push({ id: it.id, channelId, title: it.snippet?.title ?? '', itemCount: it.contentDetails?.itemCount ?? 0 });
      }
      pageToken = data.nextPageToken;
      if (!pageToken) break;
    }
    return out;
  }

  /** playlistItems.list：清單內影片 id（依清單順序） */
  async playlistVideoIds(playlistId, maxPages = 10) {
    const ids = [];
    let pageToken;
    for (let p = 0; p < maxPages; p++) {
      const data = await this.call('playlistItems', { part: 'contentDetails', playlistId, maxResults: 50, pageToken });
      for (const it of data.items ?? []) if (it.contentDetails?.videoId) ids.push(it.contentDetails.videoId);
      pageToken = data.nextPageToken;
      if (!pageToken) break;
    }
    return ids;
  }
}

export function normalizeVideo(it) {
  const sn = it.snippet ?? {};
  return {
    id: it.id,
    channelId: sn.channelId,
    title: sn.title ?? '',
    description: (sn.description ?? '').slice(0, 500),
    tags: (sn.tags ?? []).slice(0, 15),
    publishedAt: sn.publishedAt ?? null,
    duration: parseDuration(it.contentDetails?.duration),
    views: Number(it.statistics?.viewCount ?? 0),
    likes: Number(it.statistics?.likeCount ?? 0),
    ageRestricted: it.contentDetails?.contentRating?.ytRating === 'ytAgeRestricted',
    audioLang: sn.defaultAudioLanguage ?? null,
    defaultLang: sn.defaultLanguage ?? null,
  };
}

/** 頻道 RSS（免配額）：回傳最新約 15 支影片 id */
export async function rssVideoIds(channelId, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`);
  if (!res.ok) throw new Error(`RSS ${channelId} HTTP ${res.status}`);
  const xml = await res.text();
  return [...xml.matchAll(/<yt:videoId>([\w-]{6,20})<\/yt:videoId>/g)].map((m) => m[1]);
}
