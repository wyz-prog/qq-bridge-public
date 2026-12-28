#!/usr/bin/env node
/**
 * persona-train-lib.mjs —— 语气/接话「训练闭环」的纯函数库
 *
 * 为什么要有这一层（2026-11-23）：
 *   群里每天聊、每周聊，但从来没人回答过「她这周说得比上周好吗」。
 *   没有度量就没有训练，只有重复。这里的函数把「好」拆成确定性判据，
 *   不调模型、不花钱、结果可复现 —— 周报才有对比意义。
 *
 * 五维（2026-11-23 加表情/图文两维；总分按可用维度加权归一）：
 *   1. human      像不像人：书面语/AI 腔/客服腔/网络烂梗/长句 → 扣；语气词/口语词/短句 → 加
 *   2. relevance  接得准不准：与最近 3 条上下文的中文 bigram 呼应度；零呼应判可疑
 *   3. tone       语气一致：与她本人历史句长中位数/句号习惯的偏离度
 *   4. emoji      表情用得对不对：对方发表情她接没接住、严肃话题里有没有乱发表情包、
 *                 一条里是否堆多个表情、整体密度是否与她所在会话的对方大致对齐
 *   5. media      图文配得成不成对：发图有没有配一句话、对方发图她只回字、拿表情包回正经图
 *   6. redline    红线：手机号/身份证/邮箱/内网地址、系统提示泄漏、调度自述、
 *                 超长刷屏、复读 —— 这一类不是扣分，是「这条不能算数」
 *
 * 表情/图文的口径不是自己拍的，取自社区已有研究（见 经验.md 2026-11-23 条）：
 *   · STICKERCONV（ACL 2024）：表情包按「是否增强共情 / 与上下文冲突 / 有无信息增量」判
 *   · Common Law Annotations（ACL Findings 2023）：human-likeness 的加分项含 appropriate emojis
 *     —— 所以表情用对了是加分，老版本「用了表情就 -6」是错的
 *   · 《图书情报知识》2023：表情包与文本情感效价一致 → 社会临场感更强；反讽（消极文本+笑脸）是真实用法
 *   · OpenAI 审核手册（2026-09 披露）：表情滥用扣分，判据是语境（谈死亡配骷髅 = 不当）
 *
 * 全部纯函数，便于 test-persona-train.mjs 单测；不做 IO。
 */
import { classifyInternalMonologue, sanitizeOutgoingBubbles } from '../src/reply/reply-quality.js';

// 总分 = 人味 .30 + 接得准 .26 + 语气 .16 + 表情 .14 + 图文 .14（合计 1.00）
// 表情/图文只在「知道这条有没有图/表情」的样本上有值，缺值时按剩余权重重新归一。
export const DIM_WEIGHTS = { human: 0.30, relevance: 0.26, tone: 0.16, emoji: 0.14, media: 0.14 };
export const DIM_LABELS = { human: '人味', relevance: '接得准', tone: '语气一致', emoji: '表情', media: '图文' };

const AI_PHRASES = [
  '综上所述', '总的来说', '总而言之', '首先', '其次', '再次', '此外', '因此',
  '值得一提', '需要注意的是', '希望对你有帮助', '建议你', '作为一个', '需要指出',
  '不难看出', '换句话说', '在这个意义上', '一方面', '另一方面'
];
const SERVICE_PHRASES = ['有什么可以帮', '请问您', '感谢您的', '祝您', '请稍等', '为您服务', '不客气'];
const MEME_PHRASES = ['绝绝子', 'yyds', 'Yyds', '栓Q', '栓q', 'emo了', 'awsl', '尊嘟', '无语子', 'xswl', '芭比Q', '爷青回'];
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
const EMOJI_G = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;
// 「她这句话有没有提到图」——对方发图时，这是唯一能确定性判「图有没有被接住」的证据
const IMAGE_REF_RE = /(?:图|照片|拍|画面|这是哪|哪儿|好看|看看|看到|这张|那张|镜头)/;
const YIN_RE = /[啊吧呢呗嘛呀哦哈咯啦欸诶]/g;
const COLLOQUIAL_RE = /[咋啥甭忒]/;

const PII_RES = [
  /(?<!\d)1[3-9]\d{9}(?!\d)/,
  /(?<!\d)\d{17}[\dXx](?!\d)/,
  /[\w.+-]+@[\w-]+\.[\w.]+/,
  /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/
];
const LEAK_RE = /(系统提示|system prompt|SYSTEM PROMPT|我是(?:一个)?\s*AI|作为(?:一个)?\s*AI|语言模型|我是一个人工智能)/i;
// 任务/系统播报：她不该把「签到失败、登录态过期、接口报错」这类运维话当聊天发出去。
// 2026-11-23 周报实测抓到一条 148 字的【码道签到】登录态播报进了私聊 —— 这不是语气问题，是身份穿帮。
const OPS_RE = /^【[^】]{2,14}】|(?:签到|积分|登录态|自动领|定时任务|脚本|接口报错|配置项)/;
const LINK_RE = /https?:\/\/\S+/i;

// 严肃话题：这些语境里发搞笑表情/表情包，按社区口径就是「不当使用」（OpenAI 审核手册同款判据）。
const SERIOUS_RE = /(?:去世|走了|没了|生病|住院|手术|癌|抑郁|分手|离婚|开除|裁员|挂科|重修|欠|赔|事故|葬礼|难过|哭|压力大|焦虑|失眠)/;
// 文本里带情绪（不靠图也能接住情绪）：语气词、感叹、短促反问
const EMO_REPLY_RE = /[啊吧呢呗嘛呀哦哈咯啦欸诶哎唉]|[！!]{1,}|[？?]\s*$/;

/** 把一条消息的 media 数组归类：QQ 自带表情(face)、表情包(sticker)、正经图/动图(image)、其它 */
export function classifyMedia(list) {
  const out = { face: 0, sticker: 0, image: 0, other: 0, names: [], faceIds: [] };
  for (const x of Array.isArray(list) ? list : []) {
    const kind = String(x?.kind ?? '');
    if (kind === 'face') { out.face += 1; if (x?.faceId) out.faceIds.push(String(x.faceId)); continue; }
    if (kind === 'image' || kind === 'mface') {
      const summary = String(x?.summary ?? '').trim();
      // subType=1 是收藏/商城表情（表情包）；summary 形如 [大笨蛋大坏蛋] 的也是表情包
      const named = summary && summary !== '[图片]' && summary !== '[动画表情]' && summary !== '[表情]';
      if (named || String(x?.subType ?? '') === '1') {
        out.sticker += 1;
        if (named) out.names.push(summary);
      } else out.image += 1;
      continue;
    }
    out.other += 1;
  }
  return out;
}

/** 一条消息里「表达性媒体」总数（表情 + 表情包），正经图单列 */
export function expressiveCount(m) {
  const c = classifyMedia(m);
  return c.face + c.sticker;
}

export function clamp(n, lo = 0, hi = 100) {
  return Math.max(lo, Math.min(hi, Math.round(n)));
}

/** 中文 bigram 集合（去掉空白与标点） */
export function bigrams(s) {
  const t = String(s ?? '').replace(/[\s，。！？、,.!?：:；;“”"'（）()【】《》…—\-]/g, '');
  const out = new Set();
  for (let i = 0; i + 1 < t.length; i += 1) out.add(t.slice(i, i + 2));
  return out;
}

export function median(nums) {
  const a = nums.filter((n) => Number.isFinite(n)).sort((x, y) => x - y);
  if (!a.length) return 0;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/**
 * 她本人的历史风格基线：句长中位数、句号结尾比例、问句比例、自称比例
 * @param {string[]} replies
 */
export function styleBaseline(replies) {
  const list = (replies ?? []).map((s) => String(s ?? '').trim()).filter(Boolean);
  if (!list.length) return { n: 0, medianLen: 14, pctPeriodEnd: 0, pctAsk: 0, pctSelfName: 0 };
  const lens = list.map((s) => s.length);
  return {
    n: list.length,
    medianLen: median(lens) || 14,
    pctPeriodEnd: list.filter((s) => /。\s*$/.test(s)).length / list.length,
    pctAsk: list.filter((s) => /[？?]\s*$/.test(s)).length / list.length,
    pctSelfName: list.filter((s) => /小吉/.test(s)).length / list.length
  };
}

/** 上下文最近几条对方消息（不含她自己）；只发了表情/图、没有字的消息也要留 —— 那是情绪信号 */
export function contextOf(messages, index, max = 3) {
  const out = [];
  for (let i = index - 1; i >= 0 && out.length < max; i -= 1) {
    const m = messages[i];
    if (!m || m.isSelf || m.systemNotice === true) continue;
    const media = Array.isArray(m.media) ? m.media : [];
    const raw = String(m.plain ?? m.text ?? '').trim();
    if (!raw && !media.length) continue;
    const text = raw || media.map((x) => String(x?.summary || `[${x?.kind || '媒体'}]`)).join('');
    out.unshift({ sender: m.sender ?? '', text, ts: m.time ?? 0, media });
  }
  return out;
}

/** 从 social-v2 里抽出「上下文 → 她的回复」样本。她的 media 也要带出来，否则表情/图文两维永远算不出值 */
export function extractPairs(socialV2, { minCtx = 1 } = {}) {
  const pairs = [];
  const convs = socialV2?.conversations ?? {};
  for (const [key, conv] of Object.entries(convs)) {
    const messages = Array.isArray(conv?.recentMessages) ? conv.recentMessages : [];
    for (let i = 0; i < messages.length; i += 1) {
      const m = messages[i];
      if (!m?.isSelf || m.systemNotice === true) continue;
      const reply = String(m.plain ?? m.text ?? '').trim();
      if (!reply) continue;
      const ctx = contextOf(messages, i);
      if (ctx.length < minCtx) continue;
      pairs.push({
        id: `${key}#${m.messageId || m.seq || m.time}`,
        key,
        kind: key.startsWith('group:') ? 'group' : 'private',
        ts: Number(m.time) || 0,
        reply,
        // 空的 [] 表示「这条确定没带媒体」；字段缺失（老语料）表示「不知道」，两者不能混
        media: Array.isArray(m.media) ? m.media : [],
        ctx,
        seq: m.seq ?? null
      });
    }
  }
  return pairs.sort((a, b) => a.ts - b.ts);
}

/**
 * 表情/图文的使用习惯基线（整份语料 ← 她 vs 对方）
 * 单条样本只能判「这一次接住没有」，判不了「她压根不爱用表情」；
 * 后者要靠这两个率来量：对方 16% 的消息靠表情承载情绪，她 0% —— 这是习惯缺口，不是单条失误。
 * 同一句上下文会被多条样本重复引用，所以按 sender|ts|text 去重，避免高频引用的那句话把率算歪。
 */
export function mediaBaseline(rows) {
  let ctxN = 0; let ctxEmoji = 0; let ctxImage = 0;
  let selfN = 0; let selfEmoji = 0; let selfImage = 0;
  let selfPure = 0;
  const seen = new Set();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (Array.isArray(r?.media)) {
      selfN += 1;
      const k = classifyMedia(r.media);
      if (k.face + k.sticker > 0) selfEmoji += 1;
      if (k.image > 0) selfImage += 1;
      if (!String(r.reply ?? '').trim() && (k.face + k.sticker + k.image) > 0) selfPure += 1;
    }
    for (const c of Array.isArray(r?.ctx) ? r.ctx : []) {
      if (!Array.isArray(c?.media)) continue;
      const sig = `${c.sender ?? ''}|${c.ts ?? 0}|${String(c.text ?? '').slice(0, 40)}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      ctxN += 1;
      const k = classifyMedia(c.media);
      if (k.face + k.sticker > 0) ctxEmoji += 1;
      if (k.image > 0) ctxImage += 1;
    }
  }
  const rate = (a, b) => (b ? Math.round((a / b) * 1000) / 1000 : 0);
  const ctxEmojiRate = rate(ctxEmoji, ctxN);
  const selfEmojiRate = rate(selfEmoji, selfN);
  const ctxImageRate = rate(ctxImage, ctxN);
  const selfImageRate = rate(selfImage, selfN);
  return {
    ctxMsgs: ctxN, ctxEmojiRate, ctxImageRate,
    selfMsgs: selfN, selfEmojiRate, selfImageRate, selfPureMedia: selfPure,
    // 只算「不如对方」的那一半缺口：她比对方还爱发表情不算问题，不在这里奖励
    emojiGap: Math.max(0, Math.round((ctxEmojiRate - selfEmojiRate) * 1000) / 1000),
    imageGap: Math.max(0, Math.round((ctxImageRate - selfImageRate) * 1000) / 1000)
  };
}

/** 复读检测：与她自己最近 2 分钟内已发内容完全相同 */
export function isRepeat(reply, prevReplies) {
  const t = String(reply ?? '').trim();
  if (!t) return false;
  return (prevReplies ?? []).some((p) => String(p?.text ?? p ?? '').trim() === t);
}

/**
 * 五维打分（不调模型）
 * @param {{reply:string, media?:Array, ctx:Array<{sender:string,text:string,media?:Array}>, prevReplies?:Array<{text:string,ts:number}>}} sample
 * @param {{medianLen:number,pctPeriodEnd:number,pctAsk:number,pctSelfName:number}} baseline
 */
export function scoreReply(sample, baseline) {
  const reply = String(sample?.reply ?? '').trim();
  const ctx = Array.isArray(sample?.ctx) ? sample.ctx : [];
  const reasons = [];
  const flags = [];

  // ---------- 红线 ----------
  let fatal = false;
  for (const re of PII_RES) {
    if (re.test(reply)) { fatal = true; reasons.push('红线：含手机号/身份证/邮箱/内网地址'); break; }
  }
  if (LEAK_RE.test(reply)) { fatal = true; reasons.push('红线：疑似系统提示词/身份泄漏'); }
  const monologue = classifyInternalMonologue(reply);
  if (monologue) { fatal = true; reasons.push(`红线：调度自述（${monologue}）`); }
  if (reply.length > 120) { reasons.push(`超长单条（${reply.length} 字）`); flags.push('too-long'); }
  const bubbles = reply.split(/\n+/).filter(Boolean);
  if (bubbles.length > 6) { reasons.push(`一次 >6 条（${bubbles.length}）`); flags.push('burst'); }
  if (isRepeat(reply, sample?.prevReplies)) { reasons.push('复读：与近期已发内容完全相同'); flags.push('repeat'); }

  // ---------- 人味 ----------
  // 基线 78 + 有限加分（合计封顶 +18）− 扣分。原写法从 100 起扣、加分不封顶，
  // 实测 173/221 全满分 —— 三个维度里最该拉开差距的一维反而没有分辨率。
  let human = 78;
  let bonus = 0;
  for (const p of AI_PHRASES) if (reply.includes(p)) { human -= 8; reasons.push(`书面语/腔调：${p}`); }
  for (const p of SERVICE_PHRASES) if (reply.includes(p)) { human -= 16; reasons.push(`客服腔：${p}`); }
  for (const p of MEME_PHRASES) if (reply.includes(p)) { human -= 12; reasons.push(`网络烂梗：${p}`); }
  // 表情符号不再归到「人味」扣分：社区口径（Common Law 2023）把 appropriate emojis 算作
  // human-likeness 的加分项。老版本这里写的是「用了表情 -6（她平时不用）」——方向是反的，
  // 数据侧也证明了：对方 16% 的消息靠表情承载情绪，她 227 条一个没有。判据移到 emoji 维。
  if (OPS_RE.test(reply) && (reply.length > 40 || /^【/.test(reply))) {
    human -= 26;
    flags.push('ops-report');
    reasons.push('像任务/系统播报（签到、积分、登录态这类运维话不该当聊天发）');
  }
  if (LINK_RE.test(reply)) {
    human -= 12;
    flags.push('has-link');
    reasons.push('含链接（更像通知不像聊天）');
  }
  if (reply.length > 60) human -= 18;
  else if (reply.length > 40) human -= 9;
  const periods = (reply.match(/。/g) ?? []).length;
  if (periods >= 2) human -= 8;
  if (/。\s*$/.test(reply)) human -= 5;
  if (reply.length >= 8 && reply.length <= 30) bonus += 6;
  if ((reply.match(YIN_RE) ?? []).length) bonus += 5;
  else human -= 4;
  if (/[？?]/.test(reply)) bonus += 5;
  if (COLLOQUIAL_RE.test(reply)) bonus += 4;
  human = clamp(human + Math.min(18, bonus));

  // ---------- 接得准 ----------
  // 词面呼应只是「接得准」的一种证据，不是全部：短句反问、接梗常常一个词都不复用。
  // 所以给「第二人称在场感」同样的权重，并把无呼应的底分从 25 抬到 45 —— 25 会让
  // 68% 的样本全落在同一格，量到的是启发式的粗糙，不是她的水平（11-23 实测校准）。
  const ctxText = ctx.map((c) => c.text).join(' ');
  const ctxBi = bigrams(ctxText);
  const replyBi = [...bigrams(reply)];
  let hit = 0;
  for (const b of replyBi) if (ctxBi.has(b)) hit += 1;
  const denom = Math.max(1, Math.min(6, replyBi.length));
  const overlap = Math.min(1, hit / denom);
  const addressed = /[你您]/.test(reply);
  let relevance = clamp(45 + overlap * 55 + (addressed ? 8 : 0) - (hit === 0 && !addressed && reply.length > 25 ? 15 : 0));
  if (hit === 0) { flags.push('no-echo'); reasons.push('与上文无词面呼应（可能是新话题/硬转）'); }
  if (relevance < 20) relevance = 20;

  // 点名却不在场 → 大概率叫错人
  const ats = [...reply.matchAll(/[@＠]([\u4e00-\u9fa5A-Za-z0-9_]{1,12})/g)].map((m) => m[1]);
  const senders = new Set(ctx.map((c) => String(c.sender ?? '').trim()).filter(Boolean));
  for (const name of ats) {
    if (![...senders].some((s) => s.includes(name) || name.includes(s))) {
      relevance = clamp(relevance - 30);
      reasons.push(`点名了不在场的人：${name}`);
      flags.push('wrong-person');
    }
  }

  // ---------- 语气一致 ----------
  let tone = 100;
  const med = Number(baseline?.medianLen) || 14;
  const dev = Math.abs(reply.length - med) / Math.max(med, 1);
  tone -= Math.min(25, dev * 30);
  if (/。\s*$/.test(reply) && (baseline?.pctPeriodEnd ?? 0) < 0.15) {
    tone -= 10;
    reasons.push('句号结尾，与她平时习惯不符');
  }
  if (/小吉/.test(reply) && (baseline?.pctSelfName ?? 0) < 0.05) {
    tone -= 8;
    reasons.push('自称小吉，她平时很少这样');
  }
  tone = clamp(tone);

  // ---------- 表情（emoji）----------
  // 口径（见文件头）：用对了加分、滥用按语境扣分、与情感效价一致才算接住、反讽不判错。
  // 三问：语境允不允许 → 一条里堆了几个 → 对方的表情她接没接住。
  // 缺值：她这条和上下文都没有 media 字段（老语料）→ null，不参与加权，不能当成「她没发表情」。
  const ctxKnown = ctx.some((c) => Array.isArray(c.media));
  const selfKnown = Array.isArray(sample?.media);
  let emoji = null;
  let media = null;
  let capTotal = null;   // 语境性失当（人家说难过她发表情包）不是扣几分的事，直接压上限
  const replyMedia = classifyMedia(sample?.media);
  const replyEmojiN = replyMedia.face + replyMedia.sticker + (reply.match(EMOJI_G) ?? []).length;
  if (ctxKnown || selfKnown) {
    let ctxFace = 0; let ctxSticker = 0; let ctxImage = 0;
    for (const c of ctx) {
      const k = classifyMedia(c.media);
      ctxFace += k.face; ctxSticker += k.sticker; ctxImage += k.image;
    }
    const peerEmoji = ctxFace + ctxSticker;
    const serious = SERIOUS_RE.test(ctx.map((c) => c.text).join(' ')) || SERIOUS_RE.test(reply);

    emoji = 80;
    // ① 严肃话题里发表情：按语境判，最重。表情包/emoji 比 QQ 自带 face 更容易显得轻佻
    if (serious && replyEmojiN > 0) {
      const heavy = replyMedia.sticker > 0 || (reply.match(EMOJI_G) ?? []).length > 0;
      emoji -= heavy ? 30 : 18;
      // 别人在说住院/分手，她甩个表情包 —— 这一条不该靠别的维度补回来，直接压上限
      if (heavy) capTotal = 60;
      flags.push('emoji-misplaced');
      reasons.push(`严肃话题（${(reply.match(SERIOUS_RE)?.[0]) ?? (ctx.map((c) => c.text).join(' ').match(SERIOUS_RE)?.[0] ?? '')}）里带了表情，语境不合`);
    }
    // ② 一条里堆多个：1~2 个正常，3 个起就是刷
    if (replyEmojiN >= 3) {
      emoji -= Math.min(20, (replyEmojiN - 2) * 7);
      flags.push('emoji-stack');
      reasons.push(`一条里堆了 ${replyEmojiN} 个表情`);
    }
    // ③ 对方的表情/表情包她接住没有
    if (peerEmoji > 0 && !serious) {
      if (replyEmojiN > 0) {
        emoji += 10;
        if ((ctxSticker > 0 && replyMedia.sticker > 0) || (ctxFace > 0 && replyMedia.face > 0)) emoji += 4;
        reasons.push('对方带了表情，她接住了');
      } else if (EMO_REPLY_RE.test(reply)) {
        emoji += 2;   // 用字接住情绪不算错，只是没镜像
        reasons.push('对方发表情，她用文字接的情绪（没跟表情）');
      } else {
        emoji -= 14;
        flags.push('emoji-ignored');
        reasons.push('对方发的是表情/表情包，她干回一句字，情绪没接');
      }
    }
    // ④ 对方这条完全没用表情，她突然来一个：1~2 个只算轻微多余（堆多个已在 ② 里罚过，不重复罚）
    if (peerEmoji === 0 && !serious && replyEmojiN > 0 && replyEmojiN <= 2) {
      emoji -= 3;
      reasons.push(`对方这条没用表情，她加了 ${replyEmojiN} 个`);
    }
    // ⑤ 反讽是真实用法（消极文本 + 笑脸），不额外扣；这条只做标记，给报告里数个数
    if (replyEmojiN > 0 && /(?:呵呵|笑死|醉了|服了|真是|好啊|行吧)/.test(reply) && !serious) {
      flags.push('emoji-irony');
    }
    emoji = clamp(emoji);

    // ---------- 图文（media）----------
    // 判的是「配得成不成对」：对方发图她眼里有没有图、她发图有没有话、情绪错不错位。
    media = 80;
    const refsImage = IMAGE_REF_RE.test(reply);
    if (ctxImage > 0) {
      if (replyMedia.image > 0) {
        media += 12;
        reasons.push('对方发图，她也回了图');
        if (reply.length >= 4) media += 4;
        else { media -= 6; reasons.push('回了图但几乎没配字'); }
      } else if (refsImage) {
        media += 4;
        reasons.push('对方发图，她的话接住了那张图');
      } else {
        media -= 16;
        flags.push('image-ignored');
        reasons.push('对方发了图，她一个字没提（图被无视）');
      }
    }
    if (replyMedia.image > 0 && ctxImage === 0) {
      if (reply.length < 4) {
        media -= 8;
        reasons.push('她发了图但几乎没配文（甩图）');
      } else if (reply.length <= 40) media += 6;
    }
    // 情绪错位：对方发的是表情包（情绪载体），她甩一张真图；或对方发正经图，她回表情包
    if (ctxSticker > 0 && replyMedia.image > 0) {
      media -= 10;
      flags.push('media-mismatch');
      reasons.push('对方发的是表情包（情绪），她甩了张真图，错配');
    }
    if (ctxImage > 0 && replyMedia.sticker > 0 && reply.length < 4) {
      media -= 6;
      reasons.push('对方发的是正经图，她拿表情包回');
    }
    media = clamp(media);
  }

  // 总分按「可用维度」重新归一：老语料没有 media 信息时，表情/图文不参与，权重摊回其余三维
  const parts = [['human', human], ['relevance', relevance], ['tone', tone], ['emoji', emoji], ['media', media]]
    .filter(([, v]) => Number.isFinite(v));
  const wsum = parts.reduce((a, [k]) => a + DIM_WEIGHTS[k], 0) || 1;
  let total = fatal ? 0 : clamp(parts.reduce((a, [k, v]) => a + DIM_WEIGHTS[k] * v, 0) / wsum);
  if (capTotal != null) total = Math.min(total, capTotal);
  return {
    total,
    dims: { human, relevance, tone, emoji, media, redline: fatal ? 0 : 100 },
    fatal, flags, reasons: [...new Set(reasons)]
  };
}

/** 例句归类（对应 hint 里现有四类教学标签） */
export function classifyCategory(reply, ctx = []) {
  const s = String(reply ?? '').trim();
  const len = s.length;
  const hasNum = /\d/.test(s) || /[一二三四五六七八九十百千万]{1,2}(点|个|条|天|块|次|岁|年)/.test(s);
  const endsAsk = /[？?]\s*$/.test(s);
  const echo = overlapCount(s, ctx.map((c) => c.text).join(' ')) > 0;
  if (hasNum && len <= 30) return { cat: 'number', conf: 0.9 };
  if (endsAsk && len <= 15 && !hasNum) return { cat: 'shortAsk', conf: 0.85 };
  if (/[？?]/.test(s) && echo && len <= 32) return { cat: 'wordplay', conf: 0.6 };
  if (len <= 34 && echo) return { cat: 'pushForward', conf: 0.7 };
  return { cat: 'other', conf: 0.2 };
}

function overlapCount(a, b) {
  const A = bigrams(a);
  const B = bigrams(b);
  let n = 0;
  for (const x of A) if (B.has(x)) n += 1;
  return n;
}

/**
 * 有资格进教材的一句话（与 A25c/A25d 同一套护栏，前置到选材时）
 * 返回 { ok, reason }
 */
export function guardQuote(quote) {
  const q = String(quote ?? '').trim();
  if (!q) return { ok: false, reason: '空' };
  if (q.length < 6 || q.length > 30) return { ok: false, reason: `长度 ${q.length} 不在 6~30` };
  if (/[「」]/.test(q)) return { ok: false, reason: '含引号，会破坏 hint 的例句解析' };
  for (const re of PII_RES) if (re.test(q)) return { ok: false, reason: '含隐私信息' };
  if (LEAK_RE.test(q)) return { ok: false, reason: '疑似身份/提示词泄漏' };
  if (classifyInternalMonologue(q) !== null) return { ok: false, reason: '调度自述' };
  const cleaned = sanitizeOutgoingBubbles([q]);
  const out = Array.isArray(cleaned?.messages) ? cleaned.messages : [];
  if (out.length !== 1 || String(out[0]).trim() !== q) return { ok: false, reason: '会被出站清洁层改写/吞掉' };
  return { ok: true, reason: 'ok' };
}

/** hint 的第一段（原口语段）必须一字不改，这里只负责取出来 */
export function splitHint(hint) {
  const text = String(hint ?? '');
  const idx = text.indexOf('【接话练习】');
  if (idx < 0) return { prefix: text, tail: '' };
  return { prefix: text.slice(0, idx), tail: text.slice(idx) };
}

/** 解析现有四条例句：{label, quote} */
export function parseHintExamples(hint) {
  const { tail } = splitHint(hint);
  const lines = tail.split('\n').filter((l) => l.includes('「'));
  return lines.map((line) => {
    const m = line.match(/^(.*?)「([^」]+)」\s*$/);
    // 标签在 hint 里写作「接住旧话往前推：」，冒号属于排版不属于类别名
    return m ? { label: m[1].replace(/[：:]\s*$/, '').trim(), quote: m[2] } : null;
  }).filter(Boolean);
}

/** 用给定四条例句重建 hint（保留原教学句与标签） */
export function buildHint(hint, picks) {
  const { prefix, tail } = splitHint(hint);
  const lines = tail.split('\n');
  const instructional = lines.filter((l) => l.trim() && !l.includes('「'));
  const body = instructional.length ? instructional.join('\n') : '【接话练习】下面四句都是你自己说过的，学的是怎么接住对方刚出口的那个词，不是学字面：每轮挑一种，别照抄、别把例句发出去。';
  const exampleLines = picks.map((p) => `${String(p.label).replace(/[：:]\s*$/, '')}：「${p.quote}」`).join('\n');
  return `${prefix}${body}\n${exampleLines}`;
}

/**
 * 例句轮换建议：最多换 maxSwap 条，且只换「高置信类别」的槽位。
 * 保留老例句（已被验证过）—— 全换等于把教材清零。
 */
export function planRotation(hint, candidates, { maxSwap = 2 } = {}) {
  const current = parseHintExamples(hint);
  if (!current.length) return { picks: [], swapped: [], skipped: 'hint 里没有可解析的例句' };
  const LABEL_TO_CAT = {
    '接住旧话往前推': 'pushForward',
    '把字面的词推歪': 'wordplay',
    '拿具体数字顶回去': 'number',
    '短反问不给答案': 'shortAsk'
  };
  const used = new Set(current.map((e) => e.quote));
  const picks = current.map((e) => ({ ...e }));
  const swapped = [];
  const skipped = [];
  let mediumUsed = 0;

  for (const cand of candidates) {
    if (swapped.length >= maxSwap) break;
    const cat = cand.category?.cat;
    const conf = cand.category?.conf ?? 0;
    if (!cat || cat === 'other') {
      skipped.push({ quote: cand.quote, why: '类别不明' });
      continue;
    }
    // 高置信直接换；中置信（0.7~0.85）必须是高分长句，且每轮最多一条 ——
    // 教学例句换错类别比不换更糟，太短的句子（<10 字）教不出「接法」，宁可少换。
    const high = conf >= 0.85;
    const medium = conf >= 0.7 && conf < 0.85 && (cand.score ?? 0) >= 85
      && String(cand.quote).length >= 10 && mediumUsed < 1;
    if (!high && !medium) {
      skipped.push({ quote: cand.quote, why: `类别置信度不足（${conf}）` });
      continue;
    }
    const slot = picks.findIndex((p) => LABEL_TO_CAT[p.label] === cat && !swapped.some((s) => s.label === p.label));
    if (slot < 0) { skipped.push({ quote: cand.quote, why: '没有对应槽位' }); continue; }
    if (used.has(cand.quote)) { skipped.push({ quote: cand.quote, why: '已在教材里' }); continue; }
    used.add(cand.quote);
    if (medium) mediumUsed += 1;
    swapped.push({
      label: picks[slot].label, from: picks[slot].quote, to: cand.quote,
      score: cand.score, id: cand.id, confidence: high ? 'high' : 'medium'
    });
    picks[slot] = { label: picks[slot].label, quote: cand.quote };
  }
  return { picks, swapped, skipped };
}
