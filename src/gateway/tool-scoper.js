// 工具面按需检索（任务 #128）：一轮只下发「常驻 + 相关」的工具，其余按需捞回。
//
// 为什么不是「按会话砍工具」：
//   docs/外部主体统一工具面-可见性与护栏分层-20261222.md 定过口径——工具是主体的手脚，
//   按主体统一挂载；安全靠执行期动作闸（PEP），不靠藏工具。按场景藏会让模型凭旧记忆调
//   被藏的工具、撞 unknown tool，能力认知被切碎（#127 要撤的正是那个）。
//   所以本模块不删任何工具，只决定「这一轮先铺哪几个」，下一轮换个说法还能捞回来。
//
// 为什么在网关做：
//   网关在请求路径上，一处生效、不装插件、不碰 DSH 配置；出问题 fail-open 全发。
//
// 检索算法：
//   纯 BM25（k1=1.5, b=0.75），本地算，不调模型、不花钱、零依赖。
//   中文按 bigram 切（"发消息" → 发消/消息），英文按词切；工具名权重 ×3。
//
// 失败一律 fail-open：规则读不到 / 消息取不到 / 算异常 → 原样放行，绝不影响聊天。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 规则表按本文件位置反推仓库根，不依赖进程 cwd——网关是守护进程拉起的，
// cwd 不等于仓库根时相对路径会 stat 失败，整套收窄就静默失效（这个坑踩过一次）。
export const DEFAULT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../config/tool-scope-rules.json',
);

// 中文 bigram + 英文/数字词
function tokenize(text) {
  if (typeof text !== 'string' || !text) return [];
  const out = [];
  const lower = text.toLowerCase();
  // 英文/数字词
  for (const m of lower.matchAll(/[a-z0-9_]{2,}/g)) out.push(m[0]);
  // 中文 bigram（连续 CJK 段内两两组合）
  for (const seg of lower.matchAll(/[\u4e00-\u9fa5]+/g)) {
    const s = seg[0];
    if (s.length === 1) out.push(s);
    for (let i = 0; i + 1 < s.length; i++) out.push(s.slice(i, i + 2));
  }
  return out;
}

// 取工具名：线上 OpenAI 格式是 {type:'function', function:{name,...}}，
// 快照/单测里的扁平格式是 {name,...}。两种都得认——只认扁平那种会让常驻集合全部匹配不上，
// 于是 keep.size=0 触发下限保护、整轮原样全发（线上踩过：日志一直「本轮未收窄」）。
function toolNameOf(t) {
  return String(t?.function?.name ?? t?.name ?? '');
}

function docTextOf(tool) {
  // 三种字段都要兼容两种格式。只改名字不改描述/参数，会导致嵌套格式下索引里只有工具名，
  // 检索只剩「名字撞词」这一条路——新挂的工具描述写得再准也捞不出来（2026-12-26 实测踩过）。
  const fn = tool?.function ?? tool;
  const name = toolNameOf(tool);
  const desc = String(fn?.description ?? '');
  const props = fn?.parameters?.properties;
  let paramNames = '';
  if (props && typeof props === 'object') paramNames = Object.keys(props).join(' ');
  return `${name} ${name} ${name} ${desc} ${paramNames}`;
}

function buildIndex(tools) {
  const docs = tools.map((t) => {
    const toks = tokenize(docTextOf(t));
    const tf = new Map();
    for (const tk of toks) tf.set(tk, (tf.get(tk) || 0) + 1);
    return { name: toolNameOf(t), tf, len: toks.length };
  });
  const df = new Map();
  for (const d of docs) for (const tk of d.tf.keys()) df.set(tk, (df.get(tk) || 0) + 1);
  const N = docs.length || 1;
  const avgdl = docs.reduce((s, d) => s + d.len, 0) / N || 1;
  const idf = new Map();
  for (const [tk, n] of df) idf.set(tk, Math.log(1 + (N - n + 0.5) / (n + 0.5)));
  return { docs, idf, avgdl };
}

function search(index, query, topN) {
  const qToks = tokenize(query);
  if (!qToks.length) return [];
  const { docs, idf, avgdl } = index;
  const k1 = 1.5;
  const b = 0.75;
  const scored = [];
  for (const d of docs) {
    let score = 0;
    for (const tk of qToks) {
      const f = d.tf.get(tk);
      if (!f) continue;
      const w = idf.get(tk) || 0;
      score += (w * (f * (k1 + 1))) / (f + k1 * (1 - b + (b * d.len) / avgdl));
    }
    if (score > 0) scored.push({ name: d.name, score });
  }
  scored.sort((a, b2) => b2.score - a.score);
  return scored.slice(0, topN).map((x) => x.name);
}

// 从 payload.messages 里取最后一条 user 文本。
// 桥接塞进 user 消息的格式（见 session 里的 user/message 实录）：
//   〔以下是我自己的备忘，只供我自己判断…〕
//   【我此刻】…  【本子】her/journal/YYYY-MM.md 记 …  【我有什么】her/capabilities.md …
//   ——
//   你是硅基模型，我是碳基生物，你的饭俺也吃不着吧      ← 只有这一行是对方真正说的话
// 前面全是给她自己看的调度上下文。不剥掉的话，"journal / capabilities / 本子 / 场合" 这类
// 路径词会误命中 read/write/undo 等一堆无关工具（实测：闲聊句也能补进 purge_revert、workflow）。
// 只在真的出现备忘块起始标记时才剥 + 按「——」切；用户自己写的句子里的「——」不该被截。
function stripMemo(text) {
  let t = String(text ?? '');
  if (t.includes('〔以下是我自己的备忘')) {
    t = t.replace(/〔[\s\S]*?〕/g, ' ');
    const cut = t.lastIndexOf('——');
    if (cut >= 0) t = t.slice(cut + 2);
  }
  t = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ');
  return t.trim();
}

// 取最近几条 user 消息拼成检索 query。
// 只用最后一条是不够的：多轮对话里「再截一次」「好，继续」「嗯」这种短句本身没有关键词，
// 只查它就会把上一轮刚用过的工具丢掉，模型下一句只能说做不到（#127 的 unknown tool 换个形态复发）。
// 拼最近 3 条既保住话题延续，又不至于把很早的旧话题带回来。
function recentUserText(messages, maxTurns = 3) {
  if (!Array.isArray(messages)) return '';
  const texts = [];
  for (let i = messages.length - 1; i >= 0 && texts.length < maxTurns; i--) {
    const m = messages[i];
    if (!m || m.role !== 'user') continue;
    const c = m.content;
    let raw = '';
    if (typeof c === 'string') raw = c;
    else if (Array.isArray(c)) {
      raw = c
        .map((p) => (p && typeof p.text === 'string' ? p.text : ''))
        .filter(Boolean)
        .join('\n');
    }
    const t = stripMemo(raw);
    if (t) texts.push(t);
  }
  return texts.join('\n');
}

/**
 * @param {object} opts
 * @param {string} [opts.rulesPath] 规则表路径（相对项目根）
 * @param {(msg:string)=>void} [opts.log]
 * @param {()=>number} [opts.now]
 */
export function createToolScoper({ rulesPath = DEFAULT_PATH, log = () => {}, now = Date.now } = {}) {
  let cache = { mtimeMs: -1, rules: null };
  let lastWarnAt = 0;

  function warn(msg) {
    const t = now();
    if (t - lastWarnAt < 60_000) return;
    lastWarnAt = t;
    log(msg);
  }

  function load() {
    let st;
    try {
      st = fs.statSync(rulesPath);
    } catch (e) {
      // 文件缺失/读不了必须留痕：静默 fail-open 会让「收窄没生效」变成只能翻代码猜的黑箱。
      warn(`[tool-scoper] 规则表读不到（${rulesPath}），本轮按原样全发：${String(e?.message ?? e)}`);
      return null;
    }
    if (st.mtimeMs === cache.mtimeMs && cache.rules) return cache.rules;
    try {
      const doc = JSON.parse(fs.readFileSync(rulesPath, 'utf8'));
      const always = Array.isArray(doc?.alwaysOn) ? doc.alwaysOn.filter((x) => typeof x === 'string') : [];
      const related = Number.isFinite(doc?.relatedTopN) ? doc.relatedTopN : 25;
      const min = Number.isFinite(doc?.minTools) ? doc.minTools : 40;
      const max = Number.isFinite(doc?.maxTools) ? doc.maxTools : 60;
      const enabled = doc?.enabled !== false;
      // manifest（tier 2 清单）默认关：只有显式写 true 才追加，避免老配置表读不到字段时行为被动升级。
      const manifest = doc?.manifest === true;
      const rules = { alwaysOn: new Set(always), related, min, max, enabled, manifest };
      cache = { mtimeMs: st.mtimeMs, rules };
      return rules;
    } catch (e) {
      warn(`[tool-scoper] 规则读取失败，本轮按原样放行：${String(e?.message ?? e)}`);
      return cache.rules;
    }
  }

  /**
   * 就地收窄 payload.tools。
   * @returns {{before:number, after:number, kept:string[]}|null} 未改动返回 null
   */
  return function scopeTools(payload) {
    try {
      const tools = payload?.tools;
      if (!Array.isArray(tools) || tools.length < 30) return null; // 本来就少，不动
      const rules = load();
      if (!rules || !rules.enabled) return null;

      const before = tools.length;
      const alwaysSet = rules.alwaysOn;

      // 常驻优先保留
      const keep = new Set();
      for (const t of tools) {
        const n = toolNameOf(t);
        if (alwaysSet.has(n)) keep.add(n);
      }

      // 检索补足（用最近 3 条 user 消息，避免「再截一次」这类短句把上一轮的工具丢掉）
      const query = recentUserText(payload?.messages);
      let ranked = [];
      if (query) {
        const idx = buildIndex(tools);
        ranked = search(idx, query, rules.related);
        for (const n of ranked) keep.add(n);
      }

      // 下限保护：筛得太狠先别动。
      // 注意常驻本身可能就少于 minTools（当前常驻 39、下限 40），那种情况下
      // 用常驻数兜底——常驻能全加载就说明规则有效，哪怕一句没检索到也照样收窄
      // （191 → 39 已经省了八成，不该因为「没命中关键词」退回全量）。
      const floor = Math.min(rules.min, alwaysSet.size);
      if (keep.size < floor) {
        // 2026-12-26 的空转就走这里：alwaysOn 全是退役死名 → 命中 0，keep 只剩检索凑的 24 个，
        // 凑不满 floor 39 就每轮静默全量下发，日志一条没有，谁都看不出它没干活。
        warn(`[tool-scoper] 没敢收窄：本轮只凑到 ${keep.size} 个 < 下限 ${floor}（常驻名单 ${alwaysSet.size} 条），按全量放行`);
        return null;
      }
      // 上限截断：keep 本身就是「先常驻（按 tools 原序）、后检索命中」的插入顺序，
      // 直接按它的顺序截断即可，不要再拼第二份同序数据（拼重了会引用到已删的变量）。
      // 但常驻一个都不许被截断：常驻条数涨到超过 maxTools 时（2026-12-26 已到 80 条），
      // 按 max 硬切会把「每轮必发」的东西切掉，那就不是省 token 而是悄悄砍能力了。
      const ordered = [...keep];
      const alwaysHit = ordered.filter((n) => alwaysSet.has(n)).length;
      const finalNames = ordered.slice(0, Math.max(rules.max, alwaysHit));
      // 原顺序输出，减少缓存抖动
      const nameSet = new Set(finalNames);
      const kept = tools.filter((t) => nameSet.has(toolNameOf(t)));
      if (!kept.length || kept.length >= before) return null;

      payload.tools = kept;
      // 三态降级：只做「留/不留」时，被收掉的工具对模型完全不存在，它会以为自己没这个能力
      // （#127 的教训：能力认知被切碎）。对照 dsh-tool-search lib/disclosure.js 的 tier 2
      // 「只列名字」，这里把本轮没下发的名字压成一行清单附在 system 末尾：约 5 token/名，
      // 换来模型知道「有这批东西，要用先检索」。清单不进 tools、不参与 BM25、不调模型。
      if (rules.manifest) {
        const dropped = tools.map(toolNameOf).filter((n) => !nameSet.has(n));
        appendDroppedManifest(payload, dropped);
      }
      // 成功也留痕：不写这条时「这一轮到底收窄了没有」只能翻代码猜（另一处 fail-open 在 floor 分支，已各自留痕）。
      const keptNames = kept.map(toolNameOf);
      const keptSet = new Set(keptNames);
      const hit = [...alwaysSet].filter((n) => keptSet.has(n)).length;
      warn(`[tool-scoper] 收窄 ${before}→${keptNames.length} 个（常驻名单 ${alwaysSet.size} 条，本轮命中 ${hit} 条）`);
      return { before, after: keptNames.length, kept: keptNames };
    } catch (e) {
      warn(`[tool-scoper] 收窄异常，本轮按原样放行：${String(e?.message ?? e)}`);
      return null;
    }
  };
}

/**
 * 把本轮没下发的工具名附到 system 末尾（tier 2「只列名字」）。
 * 找不到可追加的 system 消息就静默跳过——这条只是能力认知的补丁，不该反过来影响主链路。
 */
function appendDroppedManifest(payload, dropped) {
  if (!dropped.length) return;
  const text =
    `\n\n[本轮未展开的工具] 下面 ${dropped.length} 个工具本轮没有下发，需要时先检索再调用` +
    `（qq 类用 qq_tool_search，其他用 mcp__lazy-hub__hub_tools）：\n${dropped.join('、')}`;
  const msgs = payload.messages;
  if (!Array.isArray(msgs) || !msgs.length) return;
  const sys = msgs.find((m) => m && m.role === 'system' && typeof m.content === 'string');
  if (sys) sys.content += text;
}