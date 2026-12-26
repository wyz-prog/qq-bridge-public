#!/usr/bin/env node
/**
 * home-proactive.mjs — 家会话「对话后回访」主动唤醒（2026-11-21）
 *
 * 老大要的：在对话里说「我去吃饭了」，过一会儿家会话的她主动回来接一句「你吃完啦／我刚也吃了」。
 * 这是**对话后回访**（follow-up），不是模拟不存在的现实动作，也不是定时轰炸。
 *
 * 技术路径：
 *   - 读家会话归档 conversations/*.jsonl，找老大（role:user）说的「暂离信号」；
 *   - 用 followup-lib 的三道闸判定该不该回访（安静够久 + 非深夜 + 未重复）；
 *   - 满足则 api.sessions.prompt({sessionId: 现役家会话id, mode:'queue'}) 注入一句提示，
 *     让家会话生成一句主动话，显示在 DSH 界面（不外发、不推 QQ）。
 *
 * 纪律（社区 + 老大规矩）：
 *   - 每天最多 2 次、安静时段（默认 23:00-08:00）不发、同一条暂离只回访一次；
 *   - 只在老大自己提了暂离（吃饭/忙/出去）时才触发——有「为什么现在说」，不是无缘无故；
 *   - 不改她任何文件、只往 session 注入一条 prompt 触发一轮真实回复（会烧 token，故默认 DRYRUN）；
 *   - 零副作用可验：--dryrun 只打印判定与将注入的话，不调 prompt、不写状态。
 *
 * 用法：
 *   node scripts/home-proactive.mjs --dryrun     # 零副作用，看判定
 *   node scripts/home-proactive.mjs --status     # 只读：当前状态与今日已回访数
 *   node scripts/home-proactive.mjs              # 真跑（需 --confirm 才注入）
 *   node scripts/home-proactive.mjs --confirm    # 真注入（低频、有闸）
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { NodeApiClient } from '../src/dsh/dsh-client.js';
import { followupCandidate, FOLLOWUP_DEFAULTS } from '../src/followup-lib.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
// 旧家会话 id（仅作 life.json 读不到时的兜底）；现役家会话以 life.json 的 homeSessionId 为准，
// 与 dsh-home-pointer-guard.mjs 同一来源，避免会话轮换后注入落到已退役的旧会话。
const LEGACY_HOME_ID = 'session-0bec137e-7525-47a1-8e67-97bc8f6ea2a1';
const WORLD_DIR = path.join(os.homedir(), '.dsh', 'worlds', 'default');
const LIFE_FILE = path.join(WORLD_DIR, 'life.json');
const CONV_DIR = path.join(WORLD_DIR, 'conversations');
const STATE_FILE = path.join(ROOT, 'state', 'home-proactive.json');

/** 解析现役家会话 id：优先 life.json 的 homeSessionId；读不到或为空才回退旧常量。 */
function resolveHomeSessionId() {
  try {
    const life = JSON.parse(fs.readFileSync(LIFE_FILE, 'utf8'));
    const id = String(life?.homeSessionId || '').trim();
    if (id) return id;
  } catch { /* life.json 不可读时走兜底 */ }
  return LEGACY_HOME_ID;
}

const CFG = {
  maxPerDay: 2,             // 每天最多主动几次（社区：多了变骚扰）
  quietFrom: 23,            // 安静时段起（北京时间小时）
  quietTo: 8,               // 安静时段止（跨午夜）
  lookbackDays: 2,          // 只扫最近 2 天的对话归档
  minQuietMs: 30 * 60 * 1000,   // 暂离后至少安静 30 分钟才回访
  maxQuietMs: 4 * 60 * 60 * 1000 // 超过 4 小时就算"他早回来了"，不回（吃饭场景）
};

// 老大说的暂离信号——只有老大**自己**要走才触发（有「为什么现在说」）。
// 必须是第一人称主语：我去吃饭 / 我先去睡了 / 我忙会 / 咱出去一下 / 我去洗澡。
// 严格排除「你去吃呗」「去玩会吧」「你先去学」这类让**她**去做事的祈使句——那不是老大暂离，
// 且她通常会当场回话，回访会变成重复。
const AWAY_RE = /(?:我|咱|我们|老子)(?:先|这就|准备|打算|得)?(?:要)?(?:去|下楼|回屋)?\s*(?:去)?\s*(?:吃(?:个|顿|口|点|顿好的)?\s*(?:饭|东西|夜宵|早饭|午饭|晚饭|好的|呗|吧|了|会|一下)|睡(?:个)?\s*(?:觉|吧|了)|出去|出门|离开|忙(?:会|一下|会儿|一阵)|弄会别的|暂时离开|走开一下|洗澡|倒杯水|买(?:点|些)?东西|透口气)/;

function stamp() {
  return new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}

// 2026-12-16：这个脚本被 wscript 隐藏调用，console.log 等于扔进黑洞，跑了两个月没人知道它在想什么。
// 从今天起同时落一份日志，方便查「她为什么没说话」。
const LOG_FILE = '/srv/\qq-bridge\\logs\\home-proactive.log';

function log(line) {
  const msg = `[home-proactive ${stamp()}] ${line}`;
  console.log(msg);
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 2 * 1024 * 1024) fs.writeFileSync(LOG_FILE, '', 'utf8');
    fs.appendFileSync(LOG_FILE, `${msg}\n`, 'utf8');
  } catch { /* 日志写不进去也不影响主流程 */ }
}

function readState() {
  try {
    const j = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return j && typeof j === 'object' ? j : { version: 1, done: {}, day: '', count: 0 };
  } catch {
    return { version: 1, done: {}, day: '', count: 0 };
  }
}

function writeState(s) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  const tmp = `${STATE_FILE}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf8');
  fs.renameSync(tmp, STATE_FILE);
}

function todayKey(now) {
  return new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }); // YYYY-MM-DD
}

function hourCN(now) {
  return Number(new Date(now).toLocaleString('en-US', { timeZone: 'Asia/Shanghai', hour: '2-digit', hour12: false }));
}

function isQuiet(now) {
  const h = hourCN(now);
  return CFG.quietFrom <= CFG.quietTo
    ? (h >= CFG.quietFrom && h < CFG.quietTo)
    : (h >= CFG.quietFrom || h < CFG.quietTo);
}

/** 读最近 N 天归档，取 role:user 的暂离信号（最后一条），返回 {text, at, seq} */
function findLatestAwaySignal(now) {
  const files = fs.readdirSync(CONV_DIR)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
    .sort()
    .reverse()
    .slice(0, CFG.lookbackDays);
  let best = null;
  const cutoff = now - CFG.maxQuietMs;
  for (const f of files) {
    let raw;
    try { raw = fs.readFileSync(path.join(CONV_DIR, f), 'utf8'); } catch { continue; }
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      if (rec.role !== 'user') continue;
      const text = String(rec.content || '').trim();
      if (!AWAY_RE.test(text)) continue;
      const at = Date.parse(rec.occurredAt || '');
      if (!Number.isFinite(at) || at < cutoff || at > now) continue;
      // 取最近一条暂离信号
      if (!best || at > best.at) best = { text, at, seq: rec.sourceSeq };
    }
  }
  return best;
}

/** 家会话最后一条消息时间（任意 role），用于判断"她已经回过话了没" */
function lastActivityAt(now) {
  const files = fs.readdirSync(CONV_DIR)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
    .sort()
    .reverse()
    .slice(0, CFG.lookbackDays);
  let best = 0;
  for (const f of files) {
    let raw;
    try { raw = fs.readFileSync(path.join(CONV_DIR, f), 'utf8'); } catch { continue; }
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      const at = Date.parse(rec.occurredAt || '');
      if (Number.isFinite(at) && at <= now && at > best) best = at;
    }
  }
  return best;
}

function makeApi() {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  const d = cfg.dsh || {};
  return new NodeApiClient(d.baseUrl, undefined, {
    token: d.authToken,
    tokenExplicit: d.authTokenExplicit === true,
    header: d.authHeader,
    prefix: d.authPrefix,
    allowRemote: d.allowRemote === true
  });
}

/**
 * 注入内容 = 扮老大说一句「我回来了」，让她自然接话。
 * 老大之前确实说过「我去吃饭了」，回来时他说话就是这个口吻——不突兀、不解释、无元叙述。
 * 只按暂离信号选一句贴合的，不编具体事实（不说"我吃了什么"，那是她该问的）。
 */
function buildPrompt(signalText) {
  const t = signalText.slice(0, 40);
  if (/吃/.test(t)) return '我吃完回来了';
  if (/睡/.test(t)) return '我睡醒了';
  if (/洗澡/.test(t)) return '我洗好了';
  if (/出去|出门|买东西/.test(t)) return '我回来了';
  if (/忙/.test(t)) return '忙完了，回来啦';
  return '我回来了';
}

async function main() {
  const argv = process.argv.slice(2);
  const dry = argv.includes('--dryrun') || !argv.includes('--confirm');
  const statusOnly = argv.includes('--status');
  const now = Date.now();
  const state = readState();
  const day = todayKey(now);
  const todayCount = state.day === day ? Number(state.count) || 0 : 0;

  if (statusOnly) {
    log(`今日 ${day} 已主动 ${todayCount}/${CFG.maxPerDay} 次；安静时段 ${isQuiet(now) ? '是' : '否'}；已回访暂离 ${Object.keys(state.done || {}).length} 条`);
    return;
  }

  log(`${dry ? 'DRYRUN（零副作用）' : '真跑'}：开始判定`);
  if (isQuiet(now)) { log('安静时段，不发'); return; }
  if (todayCount >= CFG.maxPerDay) { log(`今日已达上限 ${todayCount}/${CFG.maxPerDay}，不发`); return; }

  const signal = findLatestAwaySignal(now);
  if (!signal) { log('最近没有暂离信号（吃饭/出去/忙），不发'); return; }

  const key = String(signal.seq || signal.at);
  if (state.done?.[key]) { log('这条暂离已回访过，不重复'); return; }

  const quietMs = now - signal.at;
  if (quietMs < CFG.minQuietMs) { log(`暂离才 ${Math.round(quietMs / 60000)} 分钟，未满 ${CFG.minQuietMs / 60000} 分钟，不发`); return; }

  // 若她在他暂离之后已经说过话（自己接上了），不再回访
  const last = lastActivityAt(now);
  if (last > signal.at) { log('她在他暂离后已经说过话了，不重复回访'); return; }

  // followup-lib 三道闸（复用同口径：够格 + 时间窗 + 非深夜；这里没有 pendingTopics，传空数组，靠上面的暂离信号顶替"够格"）
  const cand = followupCandidate({
    now,
    lastInteractionAt: signal.at,
    pendingTopics: [{ weight: 60, lastMentionedAt: signal.at, createdAt: signal.at }],
    config: { ...FOLLOWUP_DEFAULTS, minQuietMs: CFG.minQuietMs, maxQuietMs: CFG.maxQuietMs, nightFrom: CFG.quietFrom, nightTo: CFG.quietTo }
  });
  if (!cand?.should) { log('followup 三道闸未过，不发' + (cand?.reason ? `（${cand.reason}）` : '')); return; }

  const prompt = buildPrompt(signal.text);
  const homeId = resolveHomeSessionId();
  log(`判定通过：暂离「${signal.text.slice(0, 30)}」已过 ${Math.round(quietMs / 60000)} 分钟；家会话 ${homeId}`);
  log(`将扮老大注入一句：「${prompt}」（她会自然接话，无元叙述）`);

  if (dry) { log('DRYRUN：未注入、未写状态（真跑加 --confirm）'); return; }

  // 真注入：往家会话 queue 一条 prompt，触发一轮生成，话显示在 DSH 界面
  try {
    const api = makeApi();
    const r = await api.sessions.prompt({
      sessionId: homeId,
      mode: 'queue',
      content: [{ type: 'text', text: prompt }]
    });
    if (!r?.result?.ok) {
      log(`注入被拒：${JSON.stringify(r?.result?.error || r).slice(0, 200)}`);
      return;
    }
    state.done = state.done || {};
    state.done[key] = { at: now, text: signal.text.slice(0, 60) };
    state.day = day;
    state.count = todayCount + 1;
    writeState(state);
    log(`已注入并记账：今日 ${state.count}/${CFG.maxPerDay}`);
  } catch (err) {
    log(`注入异常：${err?.message ?? err}`);
    // 异常不记账，下次可重试
  }
}

main().catch((err) => {
  console.error('[home-proactive] 致命错误：', err);
  process.exit(1);
});
