// 能力记忆内核（小吉自主生活 S1 的底座，2026-12-14）
//
// 为什么这么设计：
// 她能做的事只有 8 件小事（写便签、数窗口、翻旧纸条、拍屏幕、画画、唱歌、
// 上网看一页、开应用），不是一个开放工具市场。所以这里不需要向量、不需要
// 模型打分：每条能力只记「试过没有、成没成、失败几次、上次多久」，
// 让挑动作的循环自己绕开刚失败的、先探没试过的。
//
// 为什么不把成败交给提示词记忆：成败是硬账，记错一次她就会反复撞同一堵墙；
// 落盘成 JSON，进程重启不丢，控制台也能只读对账。
//
// 铁律：
//   1. 绝不抛错——这是提示词增强与动作筛选的底座，坏文件/坏配置一律降级，
//      不能让它把自主循环带崩。
//   2. 只读 state/autonomous/capabilities.json；文件里多出的动作条目保留，
//      不丢历史（别的版本写进来的也不删）。
//   3. 写盘走 atomicWriteTextSync（临时名 + rename + fsync），不裸 writeFileSync。
//   4. 不 import autonomous-intent-lib（避免循环依赖），主题命中自带小词表。
import fs from 'node:fs';
import path from 'node:path';
import { clampNumStrict as clampNum } from '../shared-utils.js';
import { atomicWriteTextSync } from '../atomic-write-sync.js';

export const CAPABILITY_DEFAULTS = Object.freeze({
  enabled: true,
  injectTopK: 3,            // 注入块最多带几条：多了挤占提示词，像在背菜单
  biasEnabled: true,       // 失败冷却 / 探索偏置开关：false 时排序一律原样
  failCooldownMs: 21600000, // 失败冷却 6 小时：刚摔过别马上再撞同一处
  maxItemChars: 110,       // 每条注入行长上限，长了她会背课文
  fallbackFull: true,      // 一条都挑不出来时把 8 条全给（免得她以为自己什么都不会）
  file: 'state/autonomous/capabilities.json'
});

// 8 条能力种子。文案第二人称/物主口吻，短、具体、说清限制；
// action 名与 autonomous-exec-lib.js 的执行器键、config.json 的动作池对齐。
export const CAPABILITY_SEEDS = Object.freeze([
  {
    action: 'write_playground',
    name: '写便签',
    can: '在我自己的 playground 里写一张便签，把此刻的念头记下来',
    limits: '只能写进 playground，单张 <64KB，碰不到别的目录'
  },
  {
    action: 'list_windows',
    name: '数窗口',
    can: '列出现在电脑上开着的窗口和进程名',
    limits: '只读标题和进程名，看不进窗口里的内容'
  },
  {
    action: 'read_file',
    name: '翻旧纸条',
    can: '翻自己以前写的便签重读一遍；也能翻自己那本本子（D:/agent-data/her 下的日记、capabilities.md、技能卡）',
    limits: '只能读白名单里的 md，单篇超过 64KB 读不了；翻得到不等于写得进去'
  },
  {
    action: 'screenshot',
    name: '拍屏幕',
    can: '拍一张此刻的屏幕存成 png',
    limits: '只有主人不在电脑前才允许拍；只留最近 10 张'
  },
  {
    action: 'draw',
    name: '画画',
    can: '按一个念头画一张图，存进 playground',
    limits: '要生图服务可用；默认关了就是画不出来'
  },
  {
    action: 'sing',
    name: '唱歌',
    can: '用一段旋律哼几句，存成音频',
    limits: '要语音服务可用；一次只唱一小段'
  },
  {
    action: 'web_read',
    name: '上网看一页',
    can: '给一个 https 网址，1~3 秒读到这一页的正文',
    limits: '只读、只许 https 公网页；本机/内网/file 一律拒；不点按钮、不登录'
  },
  {
    action: 'open_app',
    name: '开应用',
    can: '打开白名单里的一个应用',
    limits: '只有主人真离场才允许；只开白名单里的'
  }
]);

// 主题命中小词表：theme 里出现这些词就偏向对应能力。
// 只做加分，不做硬路由；拿不准时交给兜底排序，不编造命中。
const THEME_ALIASES = Object.freeze({
  write_playground: ['便签', '念头', '随手记', '纸条', '记下来', '想法'],
  list_windows: ['窗口', '进程', '桌面', '开着', '程序'],
  read_file: ['旧纸条', '日记', '重读', '翻看', '以前的', '回忆', '旧东西'],
  screenshot: ['屏幕', '截图', '拍照', '画面'],
  draw: ['画', '插画', '涂色', '图画', '涂色'],
  sing: ['唱', '歌', '旋律', '哼', '音频', '曲子'],
  web_read: ['上网', '网页', '网址', '查资料', '读一页', 'http', '新闻'],
  open_app: ['应用', '软件', '打开', 'app', '启动']
});

const CJK = '\\u3400-\\u4dbf\\u4e00-\\u9fff';
const TOKEN_RE = new RegExp(`[${CJK}]+|[a-z0-9_]+`, 'g');
const CJK_RE = new RegExp(`^[${CJK}]`);
const DAY_MS = 86_400_000;

/** 配置解析：cfg.autonomous.capabilityMemory，false 或 enabled:false 都能关；数值夹安全区间。 */
export function resolveCapabilityConfig(cfg = {}) {
  const raw = cfg?.autonomous?.capabilityMemory;
  if (raw === false || raw === null) return { ...CAPABILITY_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = CAPABILITY_DEFAULTS;
  const int = (v, def, min, max) => Math.floor(clampNum(v, min, max) ?? def);
  const file = typeof r.file === 'string' && r.file.trim() ? r.file.trim() : d.file;
  return {
    enabled: r.enabled !== false,
    injectTopK: int(r.injectTopK, d.injectTopK, 1, 10),
    biasEnabled: r.biasEnabled !== false,
    failCooldownMs: Math.floor(clampNum(r.failCooldownMs, 0, 7 * DAY_MS) ?? d.failCooldownMs),
    maxItemChars: int(r.maxItemChars, d.maxItemChars, 10, 500),
    fallbackFull: r.fallbackFull !== false,
    file
  };
}

// 种子空条目：所有计数归零，时间戳为 0。
function blankItem(seed) {
  return {
    action: seed.action,
    name: seed.name,
    can: seed.can,
    limits: seed.limits,
    firstAt: 0,
    lastAt: 0,
    lastOutcome: null,
    lastMs: 0,
    ok: 0,
    failed: 0,
    denied: 0,
    consecFails: 0,
    lastError: ''
  };
}

function num(v, def = 0) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : def;
}

// 把落盘条目里的统计字段叠到种子空条目上；名称/能力文案以种子为准（怕旧版写歪）。
function mergeStored(seed, stored) {
  const it = blankItem(seed);
  if (stored && typeof stored === 'object') {
    it.firstAt = num(stored.firstAt);
    it.lastAt = num(stored.lastAt);
    it.lastMs = num(stored.lastMs);
    it.ok = num(stored.ok);
    it.failed = num(stored.failed);
    it.denied = num(stored.denied);
    it.consecFails = num(stored.consecFails);
    it.firstOkAt = num(stored.firstOkAt);
    it.lastError = typeof stored.lastError === 'string' ? stored.lastError : '';
    if (stored.lastOutcome === 'ok' || stored.lastOutcome === 'failed' || stored.lastOutcome === 'denied') {
      it.lastOutcome = stored.lastOutcome;
    }
  }
  return it;
}

/**
 * 读能力账。缺文件/坏 JSON/缺目录都返回种子全零条目，绝不抛错；
 * 文件里有但种子里没有的动作条目原样保留，不丢历史。
 * @returns {{version:number, updatedAt:number, items:Object<string, object>}}
 */
export function loadCapabilities({ root = '', cfg = {}, fsImpl = fs } = {}) {
  const conf = resolveCapabilityConfig(cfg);
  const abs = path.join(root || '', conf.file);
  const items = {};
  for (const seed of CAPABILITY_SEEDS) items[seed.action] = blankItem(seed);

  let version = 1;
  let updatedAt = 0;
  try {
    const raw = String(fsImpl.readFileSync(abs, 'utf8'));
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      version = Number(parsed.version) || 1;
      updatedAt = num(parsed.updatedAt);
      const stored = parsed.items && typeof parsed.items === 'object' ? parsed.items : {};
      for (const [action, entry] of Object.entries(stored)) {
        const seed = CAPABILITY_SEEDS.find((s) => s.action === action);
        if (seed) {
          items[action] = mergeStored(seed, entry);
        } else if (entry && typeof entry === 'object') {
          // 别的版本/别的链路写进来的动作：原样留着，历史不丢。
          items[action] = entry;
        }
      }
    }
  } catch { /* 没文件/坏 JSON/目录不在：用全零种子兜底 */ }

  return { version, updatedAt, items };
}

function saveCapabilities({ root, cfg, state, at, fsImpl }) {
  const conf = resolveCapabilityConfig(cfg);
  const abs = path.join(root || '', conf.file);
  const body = JSON.stringify({ version: state.version || 1, updatedAt: at, items: state.items }, null, 2) + '\n';
  atomicWriteTextSync(abs, body, fsImpl);
}

/**
 * 记一次能力执行结果。
 * @param {'ok'|'failed'|'denied'} outcome 归一化后落账；其它值返回 bad-outcome。
 * @returns {{ok:boolean, item?:object, reason?:string}}
 */
export function recordCapabilityResult({ root = '', cfg = {}, action = '', outcome = '', ms = 0, at = Date.now(), error = '', fsImpl = fs } = {}) {
  const normalized = String(outcome || '').toLowerCase();
  if (normalized !== 'ok' && normalized !== 'failed' && normalized !== 'denied') {
    return { ok: false, reason: 'bad-outcome' };
  }
  const act = String(action || '');
  if (!act) return { ok: false, reason: 'empty-action' };

  const state = loadCapabilities({ root, cfg, fsImpl });
  let it = state.items[act];
  if (!it) {
    const seed = CAPABILITY_SEEDS.find((s) => s.action === act);
    if (!seed) return { ok: false, reason: 'unknown-action' };
    it = blankItem(seed);
    state.items[act] = it;
  }

  const t = num(at, Date.now());
  if (!it.firstAt) it.firstAt = t;
  it.lastAt = t;
  it.lastOutcome = normalized;
  it.lastMs = num(ms);
  if (normalized === 'ok') {
    it.ok += 1;
    it.consecFails = 0;
    it.lastError = '';
    if (!it.firstOkAt) it.firstOkAt = t;
  } else if (normalized === 'failed') {
    it.failed += 1;
    it.consecFails += 1;
    it.lastError = typeof error === 'string' ? error.slice(0, 200) : '';
  } else {
    it.denied += 1;
    it.consecFails += 1;
    it.lastError = typeof error === 'string' ? error.slice(0, 200) : '';
  }

  state.updatedAt = t;
  try {
    saveCapabilities({ root, cfg, state, at: t, fsImpl });
  } catch {
    return { ok: false, reason: 'write-failed' };
  }
  return { ok: true, item: it, firstOk: normalized === 'ok' && it.firstOkAt === t };
}

function isUsed(it) {
  return !!it && (num(it.ok) + num(it.failed) + num(it.denied)) > 0;
}

// 该动作是否该被本次挑选搁置：失败冷却 / 连续两次以上失败。
function blockReason(it, at, conf) {
  if (!it) return null;
  const last = num(it.lastAt);
  if (it.lastOutcome === 'failed' && last > 0 && at - last < conf.failCooldownMs) {
    return '刚失败过，先换一件';
  }
  if (num(it.consecFails) >= 2 && last > 0 && at - last < DAY_MS) {
    return '连续失败两次以上，先缓一缓';
  }
  return null;
}

/**
 * 按能力账给动作排序：冷却中/连续失败的进 dropped；剩下没用过的排前面（探索），
 * 用过的保持传入顺序。全部被 dropped 时原样返回顺序，dropped 照实给出。
 * @returns {{actions:string[], dropped:Array<{action:string, reason:string}>}}
 */
export function orderActionsByCapability({ root = '', cfg = {}, actions = [], at = Date.now() } = {}) {
  const conf = resolveCapabilityConfig(cfg);
  const list = Array.isArray(actions) ? actions.map(String) : [];
  if (!conf.enabled || !conf.biasEnabled) return { actions: [...list], dropped: [] };

  const state = loadCapabilities({ root, cfg });
  const dropped = [];
  const kept = [];
  for (const act of list) {
    const reason = blockReason(state.items[act], num(at, Date.now()), conf);
    if (reason) dropped.push({ action: act, reason });
    else kept.push(act);
  }
  if (kept.length === 0) return { actions: [...list], dropped };

  const unused = kept.filter((a) => !isUsed(state.items[a]));
  // 用过的那批按「新鲜度」排（count-based，见 Voyager 的 novelty search / MERCI 的计数内在奖励）：
  // 1/(1+试过次数) 越高越靠前，同分时谁更久没碰谁靠前。这样她用过的几件会自然轮着来，
  // 不会因为某件成功多就永远只做那件——新鲜感靠排序给，不靠嘴说。
  const fresh = (act) => {
    const it = state.items[act] || {};
    const tries = num(it.ok) + num(it.failed) + num(it.denied);
    return 1 / (1 + tries);
  };
  const used = kept.filter((a) => isUsed(state.items[a]))
    .sort((x, y) => fresh(y) - fresh(x) || num(state.items[x]?.lastAt) - num(state.items[y]?.lastAt));
  return { actions: [...unused, ...used], dropped };
}

// 中文 bigram 分词（与 recall 同款口径，单字不成组，去噪声）。
function tokenize(text) {
  const s = String(text ?? '').toLowerCase();
  const out = new Set();
  const segs = s.match(TOKEN_RE) || [];
  for (const seg of segs) {
    if (CJK_RE.test(seg)) {
      for (let i = 0; i + 1 < seg.length; i++) out.add(seg.slice(i, i + 2));
    } else if (seg.length >= 2) out.add(seg);
  }
  return [...out];
}

// theme 与 name/can/limits 的 bigram 命中分，另加小词表别名的精确命中。
function themeScore(it, themeTokens) {
  if (!themeTokens.length) return 0;
  const hay = `${it.name || ''} ${it.can || ''} ${it.limits || ''} ${(THEME_ALIASES[it.action] || []).join(' ')}`;
  let score = 0;
  for (const tok of themeTokens) {
    if (hay.includes(tok)) score += 1;
  }
  for (const alias of THEME_ALIASES[it.action] || []) {
    if (String(it.can || '').includes(alias) || String(it.name || '').includes(alias) || hay.includes(alias)) {
      if (tokenize(alias).some((t) => themeTokens.includes(t))) score += 1;
    }
  }
  return score;
}

function fmtTime(ms) {
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function fmtSec(ms) {
  const s = num(ms) / 1000;
  if (!s) return '';
  return `${s.toFixed(1)} 秒`;
}

// 错误原文是给控制台看的（可能带命令、路径、英文栈），进她的提示词一律洗成一句人话：
// 去掉英文/数字/路径片段，只留中文，超长截断；洗不出中文就干脆不说原因。
function dryError(raw) {
  const s = String(raw ?? '')
    .replace(/[A-Za-z0-9_./:\\-]{3,}/g, ' ')
    .replace(/[^\u4e00-\u9fff，。；、！？…\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  return s.length > 16 ? `${s.slice(0, 15)}…` : s;
}

// 单条「上次」描述：没用过 → 还没试过；失败 → 上次没成（原因只说人话）。
function describeLast(it) {
  if (!isUsed(it)) return '还没试过';
  if (it.lastOutcome === 'ok') {
    const sec = fmtSec(it.lastMs);
    return `上次 ${fmtTime(it.lastAt)} 成功${sec ? `，${sec}` : ''}`;
  }
  if (it.lastOutcome === 'failed') {
    const why = dryError(it.lastError);
    return why ? `上次没成（${why}）` : '上次没成，先放一放';
  }
  return '上次被拦下，先不碰';
}

function renderLine(it, maxItemChars) {
  let line = `- ${it.name}：${it.can}。（限制：${it.limits}；${describeLast(it)}）`;
  if (line.length > maxItemChars) line = `${line.slice(0, maxItemChars - 1)}…`;
  return line;
}

/**
 * 生成注入块。关闭时返回 ''。action 指定的那条排最前；theme 按 bigram 命中打分，
 * 命中不足按「没试过优先、试过的按最近时间倒序」补到 injectTopK；
 * fallbackFull 且一条都挑不出时 8 条全给。
 */
export function buildCapabilityBlock({ root = '', cfg = {}, action = '', theme = null, at = Date.now() } = {}) {
  const conf = resolveCapabilityConfig(cfg);
  if (!conf.enabled) return '';

  const state = loadCapabilities({ root, cfg });
  const all = CAPABILITY_SEEDS.map((s) => state.items[s.action] || blankItem(s));

  const picked = [];
  const have = new Set();
  const push = (it) => {
    if (it && !have.has(it.action)) { have.add(it.action); picked.push(it); }
  };

  if (action) push(all.find((x) => x.action === action));

  const tokens = tokenize(theme);
  const scored = all
    .map((it) => ({ it, score: themeScore(it, tokens) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);
  for (const s of scored) push(s.it);

  let fullFallback = false;
  if (picked.length === 0) {
    if (conf.fallbackFull) {
      for (const it of all) push(it);
      fullFallback = true;
    } else {
      return '';
    }
  }

  if (!fullFallback) {
    const rest = all.filter((x) => !have.has(x.action));
    const unused = rest.filter((x) => !isUsed(x));
    const used = rest.filter((x) => isUsed(x)).sort((a, b) => num(b.lastAt) - num(a.lastAt));
    for (const it of [...unused, ...used]) {
      if (picked.length >= conf.injectTopK) break;
      push(it);
    }
  }

  const lines = picked.map((it) => renderLine(it, conf.maxItemChars));
  return `你会的几件小事（只挑眼下用得上的）：\n${lines.join('\n')}`;
}

/**
 * 控制台只读对账：汇总 8 条能力的成败账。
 * @returns {{kinds:number, total:number, updatedAt:number, items:object[]}}
 */
export function capabilitySummary({ root = '', cfg = {} } = {}) {
  const state = loadCapabilities({ root, cfg });
  const items = CAPABILITY_SEEDS.map((seed) => {
    const it = state.items[seed.action] || blankItem(seed);
    return {
      action: it.action,
      name: it.name,
      can: it.can,
      limits: it.limits,
      lastAt: num(it.lastAt),
      lastOutcome: it.lastOutcome,
      lastMs: num(it.lastMs),
      ok: num(it.ok),
      failed: num(it.failed),
      denied: num(it.denied),
      consecFails: num(it.consecFails)
    };
  });
  return {
    kinds: items.length,
    total: items.reduce((n, x) => n + x.ok + x.failed + x.denied, 0),
    updatedAt: num(state.updatedAt),
    items
  };
}
