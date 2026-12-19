// 分類規則：是不是 AI、是不是劇情、是不是要排除的內容，以及題材標籤。
// 所有正規式都套用在 fold() 之後的文字（簡體＋小寫＋半形），所以只需寫簡體。
import { fold, parseTitle } from './text.mjs';

export const AI_RE = /(?:^|[^a-z])ai(?![a-z])|aigc|人工智能|ai生成|ai-generated|ai generated|ai制作/;
// 集數範圍（第1~969集、1-80集、全80集）、季（第一季、1 2季、season 2）、大結局
export const RANGE_RE = /第?\s*\d{1,4}\s*[~～\-－—至到]\s*\d{1,4}\s*集|全\s*\d{1,4}\s*集/;
export const SEASON_RE = /第\s*[一二三四五六七八九十\d]{1,3}\s*季|\d\s*[、,， ]\s*\d\s*季|season\s*\d|大结局/;
export const DRAMA_RE = /短剧|微短剧|漫剧|动态漫|剧场|连续剧|剧集|电视剧|网剧|第\s*[0-9一二三四五六七八九十百零]+\s*[集话]|drama|series|episode|(?:^|[^a-z])ep\s*\.?\s*\d|full movie|movie|电影|动漫|动画短片|动画/;
export const COMPILATION_RE = /第?\s*\d{1,4}\s*[~～\-－—至到]\s*\d{1,4}\s*集|全\s*\d{1,4}\s*集|全集|一口气看完|完整版|大结局合集|合集|full movie|full episodes?|complete series|all episodes|一次看完/;
export const TRAILER_RE = /预告|trailer|teaser|花絮|片花|先导/;
// 規則版本：規則改變時遞增，update.mjs 會重設「已排除」清單並重新回填頻道
export const RULES_VERSION = 2;

export const NON_DRAMA_RE = /解说|影评|影视解说|电影解说|剧情解说|recap|commentary|explained|盘点|混剪|教程|教学|tutorial|how to|how i made|making of|prompt|提示词|测评|评测|review|reaction|新闻|news|教你|课程|变现|赚钱|带货|副业|制作方法|怎么做|如何制作|怎么制作|工作流|workflow|comfyui|揭秘|访谈|podcast|直播回放|开箱|unboxing/;

/** 題材標籤：[顯示名稱, 正規式] */
export const GENRES = [
  ['修仙', /修仙|仙侠|修真|仙尊|仙帝|渡劫|宗门|仙界|cultivat/],
  ['重生', /重生|reborn|rebirth/],
  ['穿越', /穿越|穿书|时空|transmigrat/],
  ['霸總豪門', /霸总|总裁|豪门|千金|billionaire|\bceo\b|tycoon/],
  ['復仇逆襲', /复仇|逆袭|打脸|revenge|payback/],
  ['甜寵戀愛', /甜宠|恋爱|爱情|闪婚|romance|love|marriage/],
  ['戰神贅婿', /战神|龙王|兵王|赘婿|神医|至尊|war god/],
  ['末世', /末世|末日|丧尸|zombie|apocalyp/],
  ['古裝宮廷', /古装|宫斗|皇帝|王妃|皇后|太子|公主|宫廷|王爷|嫡女|庶女|empress|emperor/],
  ['懸疑', /悬疑|推理|侦探|探案|mystery|thriller|detective/],
  ['恐怖', /恐怖|惊悚|灵异|鬼|horror|haunted/],
  ['科幻', /科幻|机甲|星际|外星|赛博|sci-?fi|alien|cyberpunk|robot/],
  ['奇幻', /玄幻|魔法|奇幻|妖|狼人|吸血鬼|龙族|fantasy|werewolf|vampire|dragon|magic/],
  ['家庭萌寶', /萌宝|宝宝|家庭|婆婆|亲情|family|baby/],
  ['都市職場', /都市|职场|校园|学霸|office|campus/],
  ['漫劇動畫', /漫剧|动态漫|动漫|动画|anime|animation|cartoon/],
];

export function genreTags(...texts) {
  const f = fold(texts.filter(Boolean).join(' \n '));
  return GENRES.filter(([, re]) => re.test(f)).map(([name]) => name);
}

/** 頻道層級：頻道本身是否標示 AI／劇情 */
export function channelSignals(channel) {
  if (!channel) return { ai: false, drama: false };
  const f = fold(`${channel.title ?? ''} ${channel.description ?? ''}`);
  return { ai: AI_RE.test(f), drama: DRAMA_RE.test(f) };
}

/**
 * 分類一支影片。
 * opts.channel：頻道資料；opts.channelAiRatio：該頻道已知影片中標題含 AI 的比例；
 * opts.inDramaPlaylist：是否在被判定為劇的播放清單中；opts.blockedChannels / blockedWords
 */
export function classifyVideo(video, opts = {}) {
  const title = fold(video.title);
  const desc = fold((video.description ?? '').slice(0, 500));
  const tags = fold((video.tags ?? []).join(' '));
  const ch = channelSignals(opts.channel);
  const parsed = parseTitle(video.title);

  const aiTitle = AI_RE.test(title);
  const aiMeta = AI_RE.test(desc) || AI_RE.test(tags);
  const channelAi = ch.ai || (opts.channelAiRatio ?? 0) >= 0.5;
  // aiImpliedWords：本身就代表 AI 製作的字詞（例如「漫劇」「動態漫」）
  const aiImplied = (opts.aiImpliedWords ?? []).some((w) => w && title.includes(fold(w)));
  const isAI = aiTitle || aiMeta || aiImplied || channelAi || opts.seedAi === true;

  const dramaTitle = DRAMA_RE.test(title) || RANGE_RE.test(title) || SEASON_RE.test(title);
  const dramaMeta = DRAMA_RE.test(desc) || DRAMA_RE.test(tags);
  const hasEpisode = parsed.episode !== null;
  const isDrama = dramaTitle || hasEpisode || !!opts.inDramaPlaylist || ((ch.drama || dramaMeta) && (video.duration ?? 0) >= 60);

  const nonDrama = NON_DRAMA_RE.test(title);
  const trailer = TRAILER_RE.test(title);
  const compilation = COMPILATION_RE.test(title) && (video.duration ?? 0) >= 20 * 60;
  const blocked =
    (opts.blockedChannels ?? []).includes(video.channelId) ||
    (opts.blockedWords ?? []).some((w) => w && title.includes(fold(w)));
  const tooShort = (video.duration ?? 0) > 0 && video.duration < 45 && !hasEpisode && !opts.inDramaPlaylist;

  // requireAI：預設不要求 AI（所有短劇都收錄，AI 只當標籤）
  const include = (opts.requireAI ? isAI : true) && isDrama && !nonDrama && !blocked && !tooShort;
  return { include, isAI, isDrama, nonDrama, trailer, compilation, blocked, parsed };
}

/** 播放清單是否像「一部劇」 */
export function isDramaPlaylist(playlist, channel, memberStats) {
  const t = fold(playlist.title);
  if (NON_DRAMA_RE.test(t)) return false;
  if ((playlist.itemCount ?? 0) < 2) return false;
  // 「所有影片」「熱門」這類泛用清單不算一部劇
  if (/^(全部|所有|热门|最新|popular|uploads|all videos|shorts)$/.test(t.trim())) return false;
  const ch = channelSignals(channel);
  const titleLooksDrama = DRAMA_RE.test(t) || /《.+》/.test(playlist.title) || COMPILATION_RE.test(t);
  const titleAi = AI_RE.test(t);
  // memberStats：{ known, included }（清單內已知影片中被判為 AI 劇的數量）
  const ratio = memberStats && memberStats.known ? memberStats.included / memberStats.known : 0;
  return (titleLooksDrama && (titleAi || ch.ai || ratio >= 0.3)) || ratio >= 0.6;
}
