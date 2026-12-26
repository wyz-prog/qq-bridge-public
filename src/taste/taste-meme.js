// 表情审美的三个构造器（2026-12-17 从 src/taste-lib.js 搬出，原文零改写）。
// 搬走的原因很具体：taste-lib 810 行，只超 src 默认线 10 行，卡着一条 cap 授权；
// 这三件套是最独立的一块（纯统计 + 拼提示词，不碰 store 与 fs），搬完 811 → 728 行。
// 依赖方向（2026-12-19 修）：常量走 ./taste-defaults.js 这个叶子层，**不再 import taste-lib**。
// 原来读 lib 的 TASTE_DEFAULTS 构成 taste-lib ↔ taste-meme 顶层循环（arch-gate 判 P0），
// 靠「只在函数体里求值」躲 TDZ 属于时序运气，改结构才是解法。
import { truncateText } from '../md-to-plain.js';
import { TASTE_DEFAULTS } from './taste-defaults.js';

/**
 * 从表情索引 + 她的评级里算出一份统计画像。
 *
 * 这是"学习它们的数据"里**不花 token 的那一半**：纯本地统计，直接给提示词用。
 * 另一半是模型自己写下的风格描述（setStyle），两者拼起来才像"审美"——
 * 统计知道她偏好哪类、哪种长度，自述知道她**为什么**喜欢。
 */
export function memeStyleStats(index, taste, { maxCategories = 5 } = {}) {
  const memes = Array.isArray(index?.memes) ? index.memes : [];
  const liked = taste?.liked && typeof taste.liked === 'object' ? taste.liked : {};
  const disliked = taste?.disliked && typeof taste.disliked === 'object' ? taste.disliked : {};
  const byId = new Map(memes.map((m) => [m?.id, m]).filter((pair) => pair[0]));
  const likedMemes = Object.keys(liked).map((id) => byId.get(id)).filter(Boolean);
  const dislikedCats = new Set(Object.keys(disliked).map((id) => byId.get(id)?.category).filter(Boolean));

  // 分类偏好：优先只看"点赞过的那批"，没点赞记录就退化成全库分布（聊胜于无）。
  const source = likedMemes.length ? likedMemes : memes.filter((m) => m && !m.oversized);
  const counts = new Map();
  for (const m of source) {
    if (!m) continue;
    const cat = String(m.category || 'reply');
    counts.set(cat, (counts.get(cat) || 0) + 1);
  }
  const categories = [...counts.entries()]
    .filter(([cat]) => !dislikedCats.has(cat))
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxCategories)
    .map(([category, n]) => ({ category, n }));

  const labels = source.map((m) => String(m?.label || '')).filter(Boolean);
  const avgLabelChars = labels.length
    ? Math.round(labels.reduce((sum, l) => sum + l.length, 0) / labels.length)
    : 0;
  const animated = source.filter((m) => /\.gif$/i.test(String(m?.ext || m?.rel || ''))).length;

  return {
    total: memes.length,
    likedCount: likedMemes.length,
    rated: Object.keys(liked).length + Object.keys(disliked).length,
    categories,
    dislikedCategories: [...dislikedCats].slice(0, 4),
    avgLabelChars,
    animatedRatio: source.length ? Number((animated / source.length).toFixed(2)) : 0,
    sampleLabels: labels.slice(0, 6)
  };
}

/**
 * 拼出「你的表情审美」段落（给提示词看）。
 */
export function buildMemeTasteContext(stats, taste, cfg = TASTE_DEFAULTS) {
  const style = String(taste?.style || '').trim();
  const catBits = (stats?.categories || []).map((c) => `${c.category}(${c.n})`).join('、');
  if (!style && !catBits) return '';
  const lines = ['【你的表情审美】'];
  if (style) lines.push(`- 你偏爱的风格：${truncateText(style, cfg.promptMaxStyleChars ?? TASTE_DEFAULTS.promptMaxStyleChars)}`);
  if (catBits) lines.push(`- 你收藏得最多的类型：${catBits}`);
  if (stats?.avgLabelChars) lines.push(`- 你给表情起的名字通常 ${stats.avgLabelChars} 个字左右，短、口语、带情绪`);
  if (stats?.dislikedCategories?.length) lines.push(`- 你不太吃：${stats.dislikedCategories.join('、')} 这一类`);
  lines.push('想自己造一张：qq_make_meme(prompt="画面描述", category="分类", label="名字") — 会照你的审美来画，画完直接进你的库，以后能反复发。看到库里哪张特别对味/特别不对味，用 qq_meme_taste(memeId="…", verdict="like") 投一票，你的审美就是这么长出来的。');
  lines.push('收藏也照这个来：只收你真心对味的，光"看着还行"就别收——库里那 100 多张就是你的品味，别把它变成杂货堆。');
  return lines.join('\n');
}

/**
 * 造表情时追加到 prompt 后面的风格后缀。
 *
 * 为什么一定要带：agnes 默认会画出"精致插画"，而表情包的灵魂是粗糙、大字、夸张。
 * 不带风格词造出来的东西发到群里一眼就是 AI 图 —— 这是"像人"最忌讳的破绽。
 *
 * ⚠️ 这里**明确禁止模型画字**（2026-10-27 实测）：要求它写「累了」出来的是「菜子」，
 * 它是在画"像字的形状"而不是写字。文字一律交给本地 Canvas 合成（见 meme-caption.js），
 * 所以 prompt 里必须把字彻底排掉，否则会出现"AI 乱码 + 正确大字"两层文字叠在一起。
 */
export function buildMemeCreatePromptSuffix(stats, taste, { animated = false } = {}) {
  const parts = [];
  const custom = String(taste?.promptSuffix || '').trim();
  if (custom) parts.push(custom);
  parts.push('internet meme sticker style, thick black outlines, flat colors, high contrast, slightly crude hand-drawn look, exaggerated comedic facial expression, centered subject, plain or transparent-looking background, no border, no frame around the image, not a photo, not a 3D render');
  parts.push('absolutely no text, no letters, no words, no captions, no watermark, no logo anywhere in the image, clean empty area at the top');
  if (animated) parts.push('suggest motion with dynamic pose and motion lines');
  const cats = (stats?.categories || []).map((c) => c.category).slice(0, 3);
  if (cats.length) parts.push(`matches the vibe of ${cats.join(' / ')} reaction memes`);
  return parts.join(', ');
}
