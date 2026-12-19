import test from 'node:test';
import assert from 'node:assert/strict';
import { fold, toHant, detectLang, parseNumber, parseTitle, seriesKey, parseDuration } from '../pipeline/text.mjs';

test('fold：簡繁互通、全形轉半形、小寫', () => {
  assert.equal(fold('霸總的復仇'), fold('霸总的复仇'));
  assert.equal(fold('ＡＩ短劇'), 'ai短剧');
  assert.equal(fold('  AI   Drama '), 'ai drama');
});

test('toHant：簡轉繁', () => {
  assert.equal(toHant('修仙归来'), '修仙歸來');
});

test('detectLang', () => {
  assert.equal(detectLang('《霸總的復仇》第12集'), 'zh-Hant');
  assert.equal(detectLang('《霸总的复仇》第12集'), 'zh-Hans');
  assert.equal(detectLang('Shadow Queen Ep 1'), 'en');
  assert.equal(detectLang('任意標題', ['zh-TW']), 'zh-Hant');
  assert.equal(detectLang('Shadow Queen', ['en-US']), 'en');
  assert.equal(detectLang('恋するAIドラマ'), 'ja');
});

test('parseNumber：中文與阿拉伯數字', () => {
  assert.equal(parseNumber('12'), 12);
  assert.equal(parseNumber('十'), 10);
  assert.equal(parseNumber('十二'), 12);
  assert.equal(parseNumber('二十三'), 23);
  assert.equal(parseNumber('一百零二'), 102);
  assert.equal(parseNumber('abc'), null);
});

test('parseTitle：各種集數寫法', () => {
  const cases = [
    ['【AI短劇】《霸總的復仇》第12集 #AI短劇', '霸總的復仇', 12],
    ['AI短剧 | 重生之我是仙尊 EP.03', '重生之我是仙尊', 3],
    ['Doting Snake Lord Ep 5 | AI Drama', 'Doting Snake Lord', 5],
    ['【AI漫剧】修仙归来 第一百零二集', '修仙归来', 102],
    ['我的總裁老公（3/80）', '我的總裁老公', 3],
    ['Shadow Queen - Episode 12 - AI Series', 'Shadow Queen', 12],
    ['逆天邪神 第十集 AI动态漫', '逆天邪神', 10],
  ];
  for (const [title, name, ep] of cases) {
    const r = parseTitle(title);
    assert.equal(r.name, name, title);
    assert.equal(r.episode, ep, title);
  }
});

test('parseTitle：沒有集數的合輯', () => {
  const r = parseTitle('AI短劇 全集 一口氣看完｜離婚後她成了首富');
  assert.equal(r.episode, null);
  assert.equal(r.name, '離婚後她成了首富');
});

test('seriesKey：繁簡與符號不影響', () => {
  assert.equal(seriesKey('霸總的復仇!'), seriesKey('霸总的复仇'));
});

test('parseDuration', () => {
  assert.equal(parseDuration('PT1H2M3S'), 3723);
  assert.equal(parseDuration('PT45S'), 45);
  assert.equal(parseDuration('P0D'), 0);
  assert.equal(parseDuration(undefined), 0);
});
