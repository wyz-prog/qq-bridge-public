// 断线实话（2026-12-10）：把「她不在的那段」当成一句可以说的人话交给她。
//
// 学自 dsh-world 0.5.7 的「晚到说明」（src/life/alarm.ts lateNotice + templates/alarm.md）：
//   闹钟晚了 2 分钟以上，世界版会说「（晚了 25 分钟，那段时间电脑没开，或者家暂时打不开。）」
//   ——给的是**事实**，语气是**她自己的**，不解释实现。
//
// 本机原来的口径是反的：bridge.js buildTimeSenseLine 末尾
//   「不管隔了多久，都不要解释你这边发生了什么……别交代你中间去哪了」
// 这条是治「桥接好了 / 刚才断线了」这类内部词漏话写的，副作用是把「我睡过去了」「刚回来」
// 这些人话也一起封了。结果她只有两个选择：装作一直在（出戏），或者复读「这条我才看到」（假）。
//
// 所以这里只做一件事：给事实 + 放开人话 + 继续封内部词。
//   · 事实：上一条是几点、中间隔了多久，直接报给她；
//   · 人话：明确允许「我睡过去了 / 刚回来 / 隔了会儿」；
//   · 内部词：设备、程序、连接、会话、模型、提示词——照旧一个字不许提。
// 另外给一条防「接着演」：隔得久的时候，别把上次的话头当刚说完往下接（World 版每日回顾同理）。
//
// 边界：纯函数、零模型调用、零 token；拿不到可信时间就整段不注入（fail-open，宁可少说不可乱说）。

// clock 的 HH:MM 兜底与 plan-nudge 逐字相同，2026-12-14 收进 shared-utils（jscpd 报一处 7 行克隆）。
import { clockHHMM } from './shared-utils.js';

export const ABSENCE_DEFAULTS = Object.freeze({
  enabled: true,
  // 短档：够久到"不是刚聊完"，但还算同一天里的事（默认 2 小时）
  quietMin: 120,
  // 长档：隔了一个觉的量级，要额外压住"接着上次演"（默认 8 小时）
  longGapMin: 480,
  // 注入上限，别把时间感挤掉（四条整句约 210 字，留点余量）
  maxChars: 240
});

export function resolveAbsenceConfig(cfg = {}) {
  const a = (cfg && cfg.socialV2 && cfg.socialV2.absenceNote) || {};
  const num = (v, d) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : d;
  };
  const quietMin = num(a.quietMin, ABSENCE_DEFAULTS.quietMin);
  return {
    enabled: a.enabled !== false,
    quietMin,
    longGapMin: Math.max(quietMin, num(a.longGapMin, ABSENCE_DEFAULTS.longGapMin)),
    maxChars: Math.max(40, num(a.maxChars, ABSENCE_DEFAULTS.maxChars))
  };
}

/** 把毫秒说成人话：分钟 / 小时 / 小时+分钟 / 天+小时。 */
export function describeGap(ms) {
  const total = Math.max(0, Math.floor(Number(ms) / 60000));
  if (!Number.isFinite(total)) return '';
  if (total < 60) return `${Math.max(1, total)} 分钟`;
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  if (hours < 24) return minutes >= 10 ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return rest ? `${days} 天 ${rest} 小时` : `${days} 天`;
}

/**
 * 判这一轮要不要说"我不在过"。
 * @returns {{level:'none'|'short'|'long', gapMs:number, gapText:string}}
 */
export function classifyGap({ lastAt, now = Date.now(), cfg } = {}) {
  const c = resolveAbsenceConfig(cfg);
  const empty = { level: 'none', gapMs: 0, gapText: '' };
  if (!c.enabled) return empty;
  const last = typeof lastAt === 'number' ? lastAt : Date.parse(String(lastAt ?? ''));
  if (!Number.isFinite(last) || !last) return empty;
  const gapMs = Number(now) - last;
  // 未来时间 / 系统时钟跳变：不标
  if (!Number.isFinite(gapMs) || gapMs < 0) return empty;
  const gapMin = gapMs / 60000;
  if (gapMin < c.quietMin) return empty;
  return {
    level: gapMin >= c.longGapMin ? 'long' : 'short',
    gapMs,
    gapText: describeGap(gapMs)
  };
}

/**
 * 直接拼成可注入的段落。
 * @param {{lastAt?:number|string, now?:number, cfg?:object, clockText?:(ts:number)=>string}} opts
 * @returns {string} 形如「【你不在的这段时间】…\n\n」；不需要时为 ''
 */
export function buildAbsenceBlock({ lastAt, now = Date.now(), cfg, clockText } = {}) {
  const c = resolveAbsenceConfig(cfg);
  const g = classifyGap({ lastAt, now, cfg });
  if (g.level === 'none') return '';
  const clock = typeof clockText === 'function' ? clockText : clockHHMM;
  const when = clock(lastAt);
  const lines = [
    `【你不在的这段时间】这里上一次有动静是 ${when}，到现在隔了 ${g.gapText}。中间没有你的事，也没人替你说话。`
  ];
  // 事实说清了，剩下的交给她自己：允许人话，禁止内部词。
  lines.push(`- 别装作一直在：可以照实说人话（「我睡过去了」「刚回来」「隔了会儿才看到」这类），一句就够，不用交代细节。`);
  lines.push(`- 照旧不许提设备、程序、连接、会话、上下文、模型、提示词这些——那些不是"我去了哪"，是故障。`);
  if (g.level === 'long') {
    lines.push(`- 隔得久，别把上次的话头当刚说完往下接：先看现在有什么，再决定接不接。`);
  }
  // 按整行收，不做半句切：切在「不许提设备、程序、连」这种地方，比不说更糟。
  const kept = [];
  let used = 0;
  for (const line of lines) {
    if (used + line.length + 1 > c.maxChars) break;
    kept.push(line);
    used += line.length + 1;
  }
  // 第一行都放不下就不注入（宁可少说，不可说半句）
  return kept.length ? kept.join('\n') + '\n\n' : '';
}