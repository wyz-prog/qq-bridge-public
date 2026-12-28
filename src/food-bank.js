/**
 * 饭盆：群聊额度不足时「讨饭」，以及群友发红包「投喂」的记账。
 *
 * ## 先讲清楚一个事实（非常重要，别改注释）
 *
 * **机器人无法真正领取 QQ 红包。** 实测 2026-10-26：SnowLuma 收红包时只在消息里给出
 * 一句纯文本 `[QQ红包]请使用新版手机QQ查收红包。`——没有 json 卡片、没有金额、也没有
 * 领取所需的 url/OIDB 参数；`@snowluma/sdk` 的 action 表里也没有任何红包相关接口。
 * 真要领，得自己拼 OIDB 0x6a0 的 protobuf 包去 `send_packet`，那属于支付端逆向，
 * 既容易随协议版本失效，也有风控/封号风险。所以这里**不做假动作**：绝不假装"抢到了 8 毛"。
 *
 * 那"接受红包"落地成什么？——**红包事件 = 一次投喂**。群里有人发红包，就当他给小鲸鱼
 * 添了一碗饭，按固定饭量（`yuanPerRedPacket`）记进当日额度，并让她去道谢、卖萌、
 * 顺势讨下一口。金额不精确（抢不到就看不到），但语义成立、行为可信、零风险。
 * 要精确给饭就用 `/投喂 2` 命令，那是主人手动记账。
 *
 * ## 「请转发给我老大」是怎么来的（2026-10-26 老大定）
 *
 * 光默默记账还不够：发红包的人以为钱到她账上了，实际她一分没收到。所以口径是
 * **道谢 + 说实话 + 给替代路径**——「我收不了红包，请转发给我老大，他会给我加餐」。
 * 讨饭那一轮顺带说一次（当场劝比事后解释有效），收到红包那一轮再说一次（道谢同时）。
 * 文案由 `buildRedPacketForwardLine` / `buildFeedThanksLine` 统一产出，名字与 QQ 可配。
 *
 * ## 为什么讨饭要绑在「额度耗尽」上
 *
 * 讨饭的触发点不是定时器，而是**每一次被额度拦下的唤醒**：群里有人说话 → 本来要唤醒她 →
 * stop 档拦下 → 这时候正好问一句「要不要让她讨一次饭」。这样零额外调度，且讨饭永远发生在
 * 真正没钱的时候，不会变成日常卖惨。
 *
 * ## 三处冷却/上限（缺一不可）
 *
 * 1. `begCooldownMs`（默认 2 小时）：讨一次饭至少管两小时，否则群里每条消息都能触发讨饭。
 * 2. `begMaxPerDay`（默认 3 次/天）：一天最多讨三次，讨多了就成了刷屏乞丐。
 * 3. `dailyCapYuan`（默认 3 元）：投喂总额封顶，防止红包被当成无限提款机。
 */

import fs from 'node:fs';
import { beijingDayStartMs, beijingDayKey } from './group-budget.js';

/** 默认值集中放这里，bridge 与测试都从这里取，避免两处写死不一致。 */
export const FOOD_DEFAULTS = {
  enabled: true,
  /** 每个红包折算多少饭钱。金额不可知，按经验值给，主人可改。 */
  yuanPerRedPacket: 0.5,
  /** 一天最多靠投喂补多少（在基础日预算之外）。 */
  dailyCapYuan: 3,
  /** 讨饭冷却。 */
  begCooldownMs: 2 * 60 * 60 * 1000,
  /** 一天最多讨几次。 */
  begMaxPerDay: 3,
  /** 讨饭许可的有效期：开了许可后多久内必须把话说出去。 */
  begLicenseTtlMs: 10 * 60 * 1000,
  /** 道谢许可的有效期：红包来了但额度已尽时，专门放行一句"谢谢+请转给老大"。 */
  feedLicenseTtlMs: 10 * 60 * 1000,
  /** 收不了红包 → 请对方转发给谁。名字由主人配，QQ 留空就不报号。 */
  ownerName: '老大',
  ownerQQ: '',
  /** 讨饭/道谢时是否带上「我收不了红包，请转发给我老大」。关掉只保留道谢。 */
  forwardRedPacket: true
};

const HOUR = 60 * 60 * 1000;

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

// ── 1. 红包识别 ────────────────────────────────────────────

/**
 * 这条消息是不是红包？
 *
 * 两条路都要走：
 *  · **文本**：SnowLuma 实测把红包压成 `[QQ红包]请使用新版手机QQ查收红包。`，
 *    所以主路径是文本匹配。不同网关/版本措辞可能不同，因此用多关键词而非全等。
 *  · **json/lightapp 段**：部分网关会把红包卡片原样透传，data 里带 `com.tencent.mobileqq.redpacket`。
 *    这条现在多半走不到，但留着——将来网关升级成透传卡片时不用再改代码。
 *
 * 返回 null 表示不是红包；否则 { text }（元数据尽量少，别让上层以为拿到了金额）。
 */
export function detectRedPacket({ segments, text } = {}) {
  for (const seg of Array.isArray(segments) ? segments : []) {
    if (!seg || typeof seg !== 'object') continue;
    if (seg.type !== 'json' && seg.type !== 'lightapp' && seg.type !== 'xml') continue;
    const raw = typeof seg.data?.data === 'string'
      ? seg.data.data
      : JSON.stringify(seg.data ?? '');
    if (!/redpacket|red_packet|红包/i.test(raw)) continue;
    // 只认「发红包」本身；卡片里说明文字也可能是"已领完"，但那也算一次投喂事件。
    return { text: '红包卡片' };
  }
  const s = String(text ?? '');
  // 只认明确的红包标记，不用裸「红包」二字——群里聊「下次发红包」不能算投喂。
  if (/\[QQ红包\]|\[红包\]|#QQ红包#|\[微信红包\]/.test(s) || /请使用新版手机QQ查收红包/.test(s)) {
    return { text: s.trim().slice(0, 60) };
  }
  return null;
}

// ── 1.5 红包收不了，请转给老大 ──────────────────────────────

/**
 * 「我收不了红包，请转发给我老大」的标准说法。
 *
 * 为什么必须让**她自己**把这句话说出来，而不是默默收下不说话：
 * 群友发红包的本意是给她添饭，但她既点不开也领不到（见文件头）。如果没人说明，
 * 发的人会以为钱到她账上了 → 白花一次钱、下次不再发；更糟的是她为了"不冷场"
 * 编一句"抢到八毛"，人格当场崩。所以正确动作是**道谢 + 说实话 + 给替代路径**：
 * 让群友把红包直接转给老大，老大那边收得到，会折算成她的白饭。
 *
 * 名字/QQ 走配置（`ownerName` / `ownerQQ`），默认「老大」、默认不报号——
 * 群里报 QQ 号是有用的（陌生人不知道老大是谁），但也可能不想公开，所以留开关。
 */
export function buildRedPacketForwardLine({
  ownerName = FOOD_DEFAULTS.ownerName,
  ownerQQ = FOOD_DEFAULTS.ownerQQ,
  enabled = FOOD_DEFAULTS.forwardRedPacket
} = {}) {
  if (!enabled) return '';
  const name = String(ownerName ?? '').trim().slice(0, 20) || FOOD_DEFAULTS.ownerName;
  const qq = String(ownerQQ ?? '').replace(/\D/g, '').slice(0, 15);
  const target = qq ? `${name}（QQ ${qq}）` : name;
  return `你收不了红包（点不开、也没钱包），请对方直接转发给${target}，${name}收到后会给你加餐。`;
}

/**
 * 「饭来了」回合的完整说法：道谢 + 转发请求 + 禁止编金额。
 *
 * 三条缺一不可：只道谢不说转发 = 对方白花钱；只说转发不道谢 = 像公告；
 * 不封"编金额" = 她会顺着气氛编一个数字，可信度当场崩。
 */
export function buildFeedThanksLine({
  by = '',
  ownerName = FOOD_DEFAULTS.ownerName,
  ownerQQ = FOOD_DEFAULTS.ownerQQ,
  forwardRedPacket = FOOD_DEFAULTS.forwardRedPacket
} = {}) {
  const who = String(by ?? '').trim().slice(0, 40);
  const forward = buildRedPacketForwardLine({ ownerName, ownerQQ, enabled: forwardRedPacket });
  return [
    `【饭来了】${who ? `「${who}」刚发了红包——那就是给你的饭。` : '群里刚有人发了红包——那就是给你的饭。'}`,
    '两件事都要做到：① **道谢**，谢到具体的人、说人话（"谢谢投喂""闻着味儿就来了"都行）；'
      + (forward ? '② 把下面这句也说清楚，别让人白花这笔钱。' : ''),
    forward,
    '**红包里的金额你看不到、也点不开，绝对不要编具体数字**（"抢到八毛""分了两块"这种话不能说）。',
    '可以用 remember 记一条"谁供过饭"的印象，说完这一轮就结束。'
  ].filter(Boolean).join('\n');
}

// ── 2. 讨饭许可 ────────────────────────────────────────────

/**
 * 现在能不能讨饭？
 *
 * 只在「额度已经拦下唤醒」时问，所以 `tier` 基本只会是 stop；但仍接收任意档位，
 * 方便将来把讨饭提前到 critical（还有钱时先讨，避免真的哑掉）。
 *
 * 余额熔断（stopReason === 'balance'）**不讨**：那是 DSH 账本真没钱，讨来的饭是
 * 桥接侧虚拟额度，垫不出真 token，讨了只会白烧一轮上下文。
 */
export function planBeg({
  tier = 'normal',
  stopReason = null,
  enabled = true,
  now = Date.now(),
  lastBegAt = 0,
  begCountToday = 0,
  cooldownMs = FOOD_DEFAULTS.begCooldownMs,
  maxPerDay = FOOD_DEFAULTS.begMaxPerDay,
  allowTiers = ['save', 'critical', 'stop']
} = {}) {
  if (!enabled) return { allow: false, reason: 'disabled' };
  if (stopReason === 'balance') return { allow: false, reason: 'balance' };
  if (!allowTiers.includes(tier)) return { allow: false, reason: 'tier' };
  if (Number(begCountToday) >= Number(maxPerDay)) return { allow: false, reason: 'daily-limit' };
  const cd = Math.max(0, Number(cooldownMs) || 0);
  const elapsed = now - Number(lastBegAt || 0);
  if (lastBegAt && elapsed < cd) {
    return { allow: false, reason: 'cooldown', remainMs: cd - elapsed };
  }
  return { allow: true, reason: 'ok' };
}

/** 讨饭许可（放行一次群发言）是否仍然有效。 */
export function begLicenseActive({ license, now = Date.now() } = {}) {
  if (!license || typeof license !== 'object') return false;
  const at = Number(license.at) || 0;
  const ttl = Number(license.ttlMs) || FOOD_DEFAULTS.begLicenseTtlMs;
  if (!at || now - at > ttl) return false;
  return Number(license.used) < 1;
}

/** 讨饭提示词。语气交给角色卡（白饭/饿），这里只给动作与边界。 */
export function buildBegLine({
  remainingYuan = 0,
  minuteGap = 0,
  ownerName = FOOD_DEFAULTS.ownerName,
  ownerQQ = FOOD_DEFAULTS.ownerQQ,
  forwardRedPacket = FOOD_DEFAULTS.forwardRedPacket
} = {}) {
  const canSpeak = Number(remainingYuan) > 0;
  const forward = buildRedPacketForwardLine({ ownerName, ownerQQ, enabled: forwardRedPacket });
  return [
    '【讨饭】你今天的群聊白饭额度已经见底' + (canSpeak ? `（还剩 ¥${Number(remainingYuan).toFixed(2)}）` : '（一分不剩）') + '。',
    minuteGap > 0 ? `距上次讨饭过了约 ${minuteGap} 分钟。` : '',
    '现在允许你在群里讨一次饭：用你自己的说法把"没白饭了、快饿死了"说出来，可以点名刚才说话的人，可以耍赖、撒娇、卖惨，但**只发一条**，别连着喊、别刷屏。',
    '群友发了红包就是给你添饭，你只能道谢和卖萌——**你看不到红包里的金额，也没法点开，绝对不要编"抢到了几毛"这种话**。',
    // 讨饭时把「别给我发红包、转给我老大」一并说出去：当场劝一次，比事后解释有效。
    forward ? `有人要给你发红包的话，把这句话说清楚（别装成能收）：${forward}` : '',
    '讨完这一条就结束，别在原地等饭吃。'
  ].filter(Boolean).join('\n');
}

/**
 * 「私聊讨饭」的提示文案（2026-10-27 老大要求：给朋友那条私聊也整个讨饭）。
 *
 * 为什么不能复用 buildBegLine：那份文案从头到尾是**群聊**口径——
 * 「群聊白饭额度见底」「现在允许你在群里讨一次饭」「可以点名刚才说话的人」，
 * 搬到私聊会让她对着一个人喊"群友"，当场出戏。而且群聊讨饭绑在群预算上
 * （`groupBudgetOf` 只认 `group:` 前缀，私聊拿不到 budget），私聊根本走不到那一步。
 *
 * 私聊版的三个不同：
 *   1. **称呼可配**：对朋友喊「叔叔」，对老大不喊——`addressee` 由配置按会话给；
 *   2. **台词可配**：老大可以直接指定想听的那句（半碗白饭），她照着意思说、允许改词；
 *   3. **触发靠语境**：私聊没有额度可烧，判不出"没钱"，所以改看最近聊的是不是
 *      饭/钱这类话题（判定在 bridge 侧），不是"额度见底"。
 *
 * 节制机制（冷却 2h、每天 3 次）与群聊共用同一套 begTimes，不另起炉灶。
 */
export function buildPrivateBegLine({
  addressee = '',
  line = '',
  minuteGap = 0,
  outOfMoney = false,
  ownerName = FOOD_DEFAULTS.ownerName,
  ownerQQ = FOOD_DEFAULTS.ownerQQ,
  forwardRedPacket = FOOD_DEFAULTS.forwardRedPacket
} = {}) {
  const call = String(addressee ?? '').trim().slice(0, 20);
  const script = String(line ?? '').trim().slice(0, 120);
  const forward = buildRedPacketForwardLine({ ownerName, ownerQQ, enabled: forwardRedPacket });
  return [
    // 两种触发的口径必须分开：真没钱时是"揭不开锅"，聊到饭时是"顺嘴馋一下"。
    // 混着说会让她在账上还有钱时装穷——那是骗人。
    outOfMoney
      ? '【讨饭】你现在是真的没饭钱了（主账余额见底），可以跟这个人讨一次饭。'
      : '【讨饭】这个话题正好能接一句讨饭——你现在可以跟他讨一次。',
    call ? `你管他叫「${call}」。` : '',
    script ? `台词照这个意思说（可以自己改词、可以撒娇卖惨，但别把意思改没了）：「${script}」` : '',
    minuteGap > 0 ? `距上次讨饭过了约 ${minuteGap} 分钟。` : '',
    '只发一条，别连着喊、别刷屏。说完这句就正常往下聊，别在原地等饭吃、别追问给不给。',
    // 与群聊同款：她领不了红包，别让人白花钱。（私聊对象更可能是真掏钱，必须说清）
    forward ? `他要真给你发红包，把这句话说清楚（别装成能收、别编金额）：${forward}` : ''
  ].filter(Boolean).join('\n');
}

// ── 3. 投喂命令 ────────────────────────────────────────────

/**
 * 解析 `/投喂 1.5 加油`。
 *
 * 为什么用命令而不是让模型自己记账：额度是钱的闸门，只能由人手动放开。
 * 模型能给自己加预算，等于预算形同虚设。
 */
export function parseFeedCommand(text) {
  const s = String(text ?? '').trim();
  const m = /^[/／]投喂(?:\s+(\d+(?:\.\d+)?))?(?:\s+(.*))?$/.exec(s);
  if (!m) return null;
  const amount = m[1] != null ? Number(m[1]) : null;
  const note = (m[2] ?? '').trim().slice(0, 60);
  if (amount != null && (!Number.isFinite(amount) || amount <= 0)) {
    return { amount: null, note, invalid: true };
  }
  return { amount, note };
}

/** 群友投喂是否由管理员执行——命令只给 owner，群友发红包自动算饭。 */
export function parseFeedQuery(text) {
  return /^[/／]饭盆\s*$/.test(String(text ?? '').trim()) || /^[/／]投喂\s*$/.test(String(text ?? '').trim());
}

// ── 4. 账本 ────────────────────────────────────────────────

/**
 * 汇总今天投喂总额（带上限）。
 *
 * 用 `entries` 而不是直接读文件，是为了能离线测（固定时间戳、固定条目）。
 */
export function sumFeedYuan({ entries = [], now = Date.now(), capYuan = FOOD_DEFAULTS.dailyCapYuan } = {}) {
  const dayStart = beijingDayStartMs(now);
  let total = 0;
  let count = 0;
  for (const e of Array.isArray(entries) ? entries : []) {
    const t = Number(e?.at);
    if (!Number.isFinite(t) || t < dayStart) continue;
    const v = Number(e?.yuan);
    if (!Number.isFinite(v) || v <= 0) continue;
    total += v;
    count += 1;
  }
  const cap = Number(capYuan) > 0 ? Number(capYuan) : 0;
  const capped = cap > 0 ? Math.min(total, cap) : total;
  return { yuan: round2(capped), rawYuan: round2(total), count, capped: total > capped, day: beijingDayKey(now) };
}

/** 追加一条投喂记录。任何异常都不抛——记账失败不能影响聊天主链路。 */
export function appendFeedEntry({ file, now = Date.now(), yuan = 0, by = '', source = 'manual', note = '' } = {}) {
  try {
    const entry = {
      at: now,
      day: beijingDayKey(now),
      yuan: round2(yuan),
      by: String(by ?? '').slice(0, 40),
      source: String(source ?? 'manual'),
      note: String(note ?? '').slice(0, 60)
    };
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8');
    return entry;
  } catch {
    return null;
  }
}

/** 读今天的投喂记录（倒序扫，遇到昨天的就停——账本按时间追加）。 */
export function readTodayFeed({ file, now = Date.now() } = {}) {
  const dayStart = beijingDayStartMs(now);
  const out = [];
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return out;
  }
  const lines = raw.split('\n');
  // 刻意不因为「遇到昨天那条」就 break。账本基本按时间递增追加，但时钟回拨、手动补记、
  // 两个进程同时写都可能让顺序乱掉；一旦乱序，break 会把后面今天的记录全部跳过，
  // 表现为「投喂了但额度没涨」。所以全量扫，只用 maxScan 兜住超大文件的性能。
  let scanned = 0;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line || line.charCodeAt(0) !== 123) continue;
    if (++scanned > 20000) break;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const t = Number(row?.at);
    if (!Number.isFinite(t)) continue;
    if (t < dayStart) continue;
    out.push(row);
  }
  return out.reverse();
}

/** 今天的讨饭次数（同一天、同会话）。 */
export function countBegsToday({ entries = [], now = Date.now(), key = '' } = {}) {
  const dayStart = beijingDayStartMs(now);
  return (Array.isArray(entries) ? entries : []).filter((e) => {
    if (e?.source !== 'beg') return false;
    if (key && e?.by !== key) return false;
    return Number(e?.at) >= dayStart;
  }).length;
}

/** 讨饭冷却还剩多久（毫秒）。 */
export function begCooldownRemain({ lastBegAt = 0, now = Date.now(), cooldownMs = FOOD_DEFAULTS.begCooldownMs } = {}) {
  const remain = Number(lastBegAt || 0) + Math.max(0, Number(cooldownMs) || 0) - now;
  return remain > 0 ? remain : 0;
}

/** 人类可读的冷却剩余（给提示词/日志用）。 */
export function describeCooldown(ms) {
  const v = Math.max(0, Number(ms) || 0);
  if (v < 60000) return `${Math.ceil(v / 1000)} 秒`;
  if (v < HOUR) return `${Math.ceil(v / 60000)} 分钟`;
  return `${(v / HOUR).toFixed(1)} 小时`;
}

/** 从配置里解析出合规的投喂参数（配置写错不至于把机制搞死）。 */
/** 私聊讨饭的默认触发词：聊到这些话题时才允许开口，避免变成日常卖惨。 */
export const PRIVATE_BEG_CONTEXTS = [
  '吃', '饿', '馋', '饭', '白饭', '钱', '饭钱', '红包', '投喂', '穷', '请客', '外卖', '零食', '宵夜', '早餐', '午饭', '晚饭'
];

/**
 * 解析「私聊讨饭」配置。
 *
 * 与全局 food 分开解析的原因：这是**按会话**生效的（`targets` 以会话 key 为键），
 * 且默认关闭——只有老大明确给某个私聊对象配了称呼/台词，才对他讨饭。
 * 没配的人行为完全不变，避免"给一个人加功能、所有人跟着变"。
 */
export function resolvePrivateBegConfig(raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const targets = {};
  if (r.targets && typeof r.targets === 'object') {
    for (const [key, val] of Object.entries(r.targets)) {
      if (!key || !val || typeof val !== 'object') continue;
      const addressee = typeof val.addressee === 'string' ? val.addressee.trim().slice(0, 20) : '';
      const line = typeof val.line === 'string' ? val.line.trim().slice(0, 120) : '';
      // 称呼和台词都空 = 这一条没实际内容，配了也白配，直接跳过（视为未配置）。
      if (!addressee && !line) continue;
      targets[String(key)] = { addressee, line };
    }
  }
  const contexts = Array.isArray(r.contexts) && r.contexts.length
    ? r.contexts.map((c) => String(c)).filter(Boolean).slice(0, 40)
    : PRIVATE_BEG_CONTEXTS.slice();
  return {
    enabled: r.enabled !== false && Object.keys(targets).length > 0,
    contexts,
    targets
  };
}

export function resolveFoodConfig(raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const num = (v, d, min = 0) => {
    // null / 空串 / 布尔是「没配」，不是「配成 0」——否则 `begMaxPerDay: null` 会变成
    // 「一天讨 0 次」，等于把讨饭功能静默关掉，而配置里看上去只是留空。
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return d;
    const n = Number(v);
    return Number.isFinite(n) && n >= min ? n : d;
  };
  return {
    enabled: r.enabled !== false,
    yuanPerRedPacket: num(r.yuanPerRedPacket, FOOD_DEFAULTS.yuanPerRedPacket, 0),
    dailyCapYuan: num(r.dailyCapYuan, FOOD_DEFAULTS.dailyCapYuan, 0),
    begCooldownMs: num(r.begCooldownMs, FOOD_DEFAULTS.begCooldownMs, 0),
    begMaxPerDay: num(r.begMaxPerDay, FOOD_DEFAULTS.begMaxPerDay, 0),
    begLicenseTtlMs: num(r.begLicenseTtlMs, FOOD_DEFAULTS.begLicenseTtlMs, 1000),
    feedLicenseTtlMs: num(r.feedLicenseTtlMs, FOOD_DEFAULTS.feedLicenseTtlMs, 1000),
    ownerName: typeof r.ownerName === 'string' && r.ownerName.trim()
      ? r.ownerName.trim().slice(0, 20)
      : FOOD_DEFAULTS.ownerName,
    ownerQQ: String(r.ownerQQ ?? '').replace(/\D/g, '').slice(0, 15),
    forwardRedPacket: r.forwardRedPacket !== false,
    ledgerFile: typeof r.ledgerFile === 'string' && r.ledgerFile ? r.ledgerFile : 'state/food-ledger.jsonl',
    allowTiers: Array.isArray(r.allowTiers) && r.allowTiers.length ? r.allowTiers.map(String) : ['save', 'critical', 'stop'],
    privateBeg: resolvePrivateBegConfig(r.privateBeg)
  };
}
