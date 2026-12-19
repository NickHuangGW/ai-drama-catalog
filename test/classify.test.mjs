import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyVideo, genreTags, isDramaPlaylist } from '../pipeline/classify.mjs';

const v = (title, extra = {}) => ({ id: 'x', channelId: 'UC1', title, description: '', duration: 180, ...extra });

test('收錄：標題同時有 AI 與劇情訊號', () => {
  assert.equal(classifyVideo(v('【AI短劇】霸總的復仇 第1集')).include, true);
  assert.equal(classifyVideo(v('AI Drama | Shadow Queen Ep 1')).include, true);
});

test('排除：教學、評測、新聞', () => {
  for (const t of ['AI短劇怎麼做？教學', 'AI短剧 制作方法 全流程', 'ComfyUI AI drama workflow', 'AI短劇 新聞']) {
    assert.equal(classifyVideo(v(t)).include, false, t);
  }
});

test('一般短劇（沒有 AI 訊號）預設也收錄，但 isAI 為 false；requireAI 時排除', () => {
  const r = classifyVideo(v('霸總的復仇 第1集'));
  assert.equal(r.include, true);
  assert.equal(r.isAI, false);
  assert.equal(classifyVideo(v('霸總的復仇 第1集'), { requireAI: true }).include, false);
});

test('排除：影視解說、影評', () => {
  for (const t of ['電影解說：霸總的復仇 第1集', '短劇影評 霸總的復仇']) assert.equal(classifyVideo(v(t)).include, false, t);
});

test('頻道標示 AI 時，標題沒寫 AI 也收錄', () => {
  const r = classifyVideo(v('霸總的復仇 第1集'), { channel: { title: 'AI短劇工坊', description: '' } });
  assert.equal(r.include, true);
});

test('預告標記、過短排除、黑名單', () => {
  assert.equal(classifyVideo(v('AI短劇 霸總的復仇 預告')).trailer, true);
  assert.equal(classifyVideo(v('AI短劇 精彩片段', { duration: 20 })).include, false);
  assert.equal(classifyVideo(v('AI短劇 第1集'), { blockedChannels: ['UC1'] }).include, false);
  assert.equal(classifyVideo(v('AI短劇 某某劇 第1集'), { blockedWords: ['某某'] }).include, false);
});

test('合輯：標題含全集且長度 ≥ 20 分鐘', () => {
  assert.equal(classifyVideo(v('AI短劇 全集 一口氣看完', { duration: 3600 })).compilation, true);
  assert.equal(classifyVideo(v('AI短劇 全集', { duration: 300 })).compilation, false);
});

test('題材標籤（繁簡皆可）', () => {
  assert.deepEqual(genreTags('重生之我是仙尊 修仙'), ['修仙', '重生']);
  assert.ok(genreTags('霸總的復仇').includes('霸總豪門'));
  assert.ok(genreTags('Billionaire revenge').includes('復仇逆襲'));
});

test('播放清單判定', () => {
  const aiCh = { title: 'AI短劇工坊' };
  assert.equal(isDramaPlaylist({ title: '霸總的復仇 全集', itemCount: 10 }, aiCh, { known: 10, included: 10 }), true);
  assert.equal(isDramaPlaylist({ title: 'AI 教學', itemCount: 10 }, aiCh, { known: 10, included: 0 }), false);
  assert.equal(isDramaPlaylist({ title: '霸總的復仇', itemCount: 1 }, aiCh, { known: 1, included: 1 }), false);
  assert.equal(isDramaPlaylist({ title: '我的清單', itemCount: 5 }, {}, { known: 5, included: 4 }), true);
});

test('題材標籤不受說明欄固定 #標籤 影響', async () => {
  const { assemble } = await import('../pipeline/assemble.mjs');
  const boiler = '#重生 #穿越 #修仙 #霸總 #甜寵';
  const v = { id: 'a', channelId: 'C', title: 'AI短劇《末日求生》第1集 #末世', description: boiler, duration: 300, publishedAt: '2026-11-01T00:00:00Z' };
  const v2 = { ...v, id: 'b', title: 'AI短劇《末日求生》第2集 #末世' };
  const { series } = assemble({ channels: { C: { id: 'C', title: 'AI短劇台' } }, playlists: {}, videos: { a: v, b: v2 } }, {});
  assert.deepEqual(series[0].tags, ['末世']);
  assert.ok(!series[0].q.includes('修仙'));
});

test('aiImpliedWords：「漫劇」本身就算 AI 作品', () => {
  const v = { id: 'x', channelId: 'C', title: '全民求生 第1集 漫劇', description: '', duration: 600 };
  assert.equal(classifyVideo(v).isAI, false);
  assert.equal(classifyVideo(v, { aiImpliedWords: ['漫剧'] }).isAI, true);
});

test('使用者回報的三部：集數範圍、季、合輯都能辨識', () => {
  const long = { duration: 4 * 3600 };
  const a = classifyVideo(v('【大結局完整版】别人拼命求通关，他却成了副本老大《惊悚游戏：我成了副本老大第一季》第1~969集#云阙短剧#短剧#一口气看完', long));
  assert.equal(a.include, true);
  assert.equal(a.compilation, true);
  assert.equal(a.parsed.episode, null);
  assert.equal(a.parsed.name, '惊悚游戏:我成了副本老大第一季');
  const b = classifyVideo(v('全民求生開局只發一份補給，庇護所竟已升成滿級堡壘！#漫剧 #AI漫剧 #玄幻', long));
  assert.equal(b.include, true);
  assert.equal(b.isAI, true);
  const c = classifyVideo(v('全球殺機 天黑請睜眼1 2季！淩晨兩點半，宿舍樓突遭怪物入侵', long));
  assert.equal(c.include, true);
});
