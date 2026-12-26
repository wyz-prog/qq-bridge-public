// 计划层（2026-12-08）：把行为从「确定性轮转」换成「执行一个小计划」。
//
// 为什么要有它：
//   以前每一跳都是独立抽动作（读纸条 / 写便签 / 数窗口），彼此不连，
//   于是她能"动"但没有"在做什么"。计划层让一次心跳开一个两小步的计划
//   （先回想、再写），下一步接着上一步走；做完、失败、超时都留着痕迹。
//
// 为什么默认关（enabled 只有显式 true 才生效）：
//   计划会跨心跳持有状态，行为变化最大，先在影子期跑通再开；
//   默认关保证"没人配置时她仍按旧逻辑动"，不会因为升级悄悄改性格。
//
// 为什么失败要留痕：
//   denied / failed 直接关门并把原因写进 plan + plan-log.jsonl，
//   否则"卡住的计划"会每轮被重试一次，日志里却看不出她一直在撞同一面墙。
//
// 铁律：顶层零副作用（import 不建目录不读盘）；所有函数容错不抛；
//       只写 state/autonomous 下自己的两个文件，不碰审计链与经历账。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readArcs, activeArc } from './autonomous-arc-lib.js';
import { clampIntFloor as clampInt, absPathJoin as absPath } from '../shared-utils.js';

export const PLAN_DEFAULTS = Object.freeze({
  enabled: false,          // 默认关：必须显式 true 才生效
  cooldownMs: 10800000,    // 同一条弧上的计划失败后，3 小时内不重开
  maxSteps: 3,
  expireMs: 21600000,      // 6 小时没推进 → 判过期（人不会挂着一个念头过夜）
  file: 'state/autonomous/plan.json',
  logFile: 'state/autonomous/plan-log.jsonl'
});

const STEP_KIND_ACTION = Object.freeze({
  recall: 'read_file',
  note: 'write_playground'
});



export function resolvePlanConfig(cfg = {}) {
  const raw = cfg?.autonomous?.plan;
  if (raw === false) return { ...PLAN_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const d = PLAN_DEFAULTS;
  return {
    // 只有显式 true 才开：字符串 "true"、1、缺省一律视为关（配置写错不该改变行为）。
    enabled: r.enabled === true,
    cooldownMs: clampInt(r.cooldownMs, d.cooldownMs, 0, 7 * 86400000),
    maxSteps: clampInt(r.maxSteps, d.maxSteps, 1, 6),
    expireMs: clampInt(r.expireMs, d.expireMs, 600000, 7 * 86400000),
    file: typeof r.file === 'string' && r.file.trim() ? r.file.trim() : d.file,
    logFile: typeof r.logFile === 'string' && r.logFile.trim() ? r.logFile.trim() : d.logFile
  };
}



function readJson(file, fsImpl) {
  try { return JSON.parse(fsImpl.readFileSync(file, 'utf8')); } catch { return null; }
}

/** 读当前计划；缺失 / 坏文件 / 形状不对一律 null（不抛）。 */
export function readPlan({ root = '', cfg = {}, fsImpl = fs } = {}) {
  const c = resolvePlanConfig(cfg);
  const obj = readJson(absPath(root, c.file), fsImpl);
  if (!obj || typeof obj !== 'object') return null;
  if (typeof obj.id !== 'string' || !obj.id) return null;
  if (!Array.isArray(obj.steps) || !obj.steps.length) return null;
  return obj;
}

/** 写当前计划（临时文件 + 改名）。失败返回原因，不抛。 */
export function writePlan({ root = '', cfg = {}, plan = null, fsImpl = fs } = {}) {
  const c = resolvePlanConfig(cfg);
  const file = absPath(root, c.file);
  if (!plan || typeof plan !== 'object') return { ok: false, reason: 'no-plan', file };
  try {
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fsImpl.writeFileSync(tmp, JSON.stringify(plan, null, 2), 'utf8');
    fsImpl.renameSync(tmp, file);
    return { ok: true, file, planId: plan.id };
  } catch (e) {
    return { ok: false, reason: 'write-failed:' + String(e?.message ?? e).slice(0, 80), file };
  }
}

// 计划账：一行一个事件，只追加不改写。留痕是这一层存在的意义，写失败也不抛。
function appendPlanLog({ root, cfg, row, fsImpl = fs, appendFileImpl = null }) {
  const c = resolvePlanConfig(cfg);
  const file = absPath(root, c.logFile);
  try {
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    const append = typeof appendFileImpl === 'function'
      ? appendFileImpl
      : (p, body) => fsImpl.appendFileSync(p, body, 'utf8');
    append(file, JSON.stringify(row) + '\n');
    return { ok: true, file };
  } catch (e) {
    return { ok: false, reason: 'log-failed:' + String(e?.message ?? e).slice(0, 80) };
  }
}

// recall 素材摘要：字符串直接用；对象取常见字段；取不到就空串（空串=没素材）。
function recallSummary(recall) {
  if (typeof recall === 'string') return recall.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (recall && typeof recall === 'object') {
    for (const k of ['text', 'summary', 'note', 'title', 'theme']) {
      if (typeof recall[k] === 'string' && recall[k].trim()) {
        return recall[k].replace(/\s+/g, ' ').trim().slice(0, 60);
      }
    }
    if (Array.isArray(recall.items)) {
      const first = recall.items.find((x) => typeof x === 'string' && x.trim());
      if (first) return first.replace(/\s+/g, ' ').trim().slice(0, 60);
    }
  }
  return '';
}

/**
 * 开一个新计划。
 * 没有弧也没有可回想素材 → null：没素材就不开计划，
 * 不许为了"看起来在计划"而编一个目标出来。
 */
export function startPlan({ root = '', cfg = {}, at = Date.now(), arc = null, recall = null } = {}) {
  const c = resolvePlanConfig(cfg);
  const atMs = Number(at);
  const now = Number.isFinite(atMs) ? atMs : Date.now();
  const summary = recallSummary(recall);
  const arcId = typeof arc?.id === 'string' && arc.id ? arc.id : null;
  const arcTitle = typeof arc?.title === 'string' && arc.title.trim() ? arc.title.trim() : null;
  if (!arcId && !summary) return null;

  // 目标只用已有素材拼一句中文，不调模型：计划层要便宜、要能复盘、要确定性。
  let goal;
  if (arcTitle && summary) goal = `沿着「${arcTitle}」这条线，先回想「${summary}」，再写一张便签。`;
  else if (arcTitle) goal = `沿着「${arcTitle}」这条线，先翻一张旧纸条，再写一张便签。`;
  else goal = `先回想「${summary}」，再写一张便签。`;

  const steps = [
    { kind: 'recall', action: STEP_KIND_ACTION.recall },
    { kind: 'note', action: STEP_KIND_ACTION.note }
  ].slice(0, c.maxSteps);

  const seed = JSON.stringify({ at: now, arcId, goal });
  const id = 'plan-' + crypto.createHash('sha1').update(seed).digest('hex').slice(0, 8);

  return {
    id,
    arcId,
    arcTitle,
    goal,
    steps,
    stepIndex: 0,
    status: 'open',
    createdAt: now,
    updatedAt: now
  };
}

/** step → 执行器动作名；未知返回 null（调用方据此判"这步做不了"）。 */
export function stepAction(step) {
  if (!step || typeof step !== 'object') return null;
  const action = typeof step.action === 'string' ? step.action : STEP_KIND_ACTION[step.kind];
  return action === 'read_file' || action === 'write_playground' ? action : null;
}

/**
 * 推进计划：返回当前该做的那一步，或按需开新计划。
 * @returns {{plan:object|null, step:object|null, started:boolean, reason?:string}}
 */
export function advancePlan({
  root = '', cfg = {}, at = Date.now(), arcs = null, recall = null, fsImpl = fs
} = {}) {
  const c = resolvePlanConfig(cfg);
  if (!c.enabled) return { plan: null, step: null, started: false, reason: 'disabled' };
  const atMs = Number(at);
  const now = Number.isFinite(atMs) ? atMs : Date.now();

  let plan = readPlan({ root, cfg, fsImpl });
  // 这条计划最后一次真实推进的时刻：冷却要按它算，不能按"刚才打上 expired 戳"的时刻算，
  // 否则过期计划会把自己冷却住，永远开不出下一条。
  let lastActiveAt = plan ? (Number(plan.updatedAt) || 0) : 0;

  if (plan && plan.status === 'open') {
    const age = now - (Number(plan.updatedAt) || 0);
    // 还在有效期内：接着做当前这一步，不重开、不重置 stepIndex。
    if (age <= c.expireMs) {
      const step = plan.steps[plan.stepIndex] ?? null;
      return { plan, step, started: false, reason: step ? 'running' : 'no-step' };
    }
    // 超时：先落一个 expired 并留痕，再走"开新计划"的路径。
    // 不先标记就开新计划，这条卡住的计划会从账上消失（看不出她曾经卡过）。
    const stalledStep = plan.steps[plan.stepIndex] ?? null;
    plan = { ...plan, status: 'expired', reason: 'step-timeout', updatedAt: now };
    writePlan({ root, cfg, plan, fsImpl });
    appendPlanLog({
      root, cfg, fsImpl,
      row: {
        at: now, event: 'plan-expire', planId: plan.id, arcId: plan.arcId,
        stepIndex: plan.stepIndex, action: stepAction(stalledStep), outcome: 'expired', reason: 'step-timeout'
      }
    });
  }

  const arcList = Array.isArray(arcs) ? arcs : readArcs({ root, cfg, fsImpl }).arcs;
  const arc = activeArc(arcList, now);

  // 同弧冷却：上一个非 open 的计划（done/failed/expired）就在这条弧上，
  // 且还没过 cooldownMs → 不开新计划。撞过墙就别立刻再撞一次。
  if (plan && plan.status !== 'open' && plan.arcId && arc && plan.arcId === arc.id) {
    const since = now - lastActiveAt;
    if (since >= 0 && since < c.cooldownMs) {
      return { plan, step: null, started: false, reason: 'cooldown' };
    }
  }

  const next = startPlan({ root, cfg, at: now, arc, recall });
  if (!next) return { plan: null, step: null, started: false, reason: 'no-material' };

  const written = writePlan({ root, cfg, plan: next, fsImpl });
  appendPlanLog({
    root, cfg, fsImpl,
    row: {
      at: now, event: 'plan-start', planId: next.id, arcId: next.arcId,
      stepIndex: 0, action: stepAction(next.steps[0]), outcome: written.ok ? 'ok' : 'write-failed',
      reason: written.ok ? 'start' : written.reason
    }
  });
  return { plan: next, step: next.steps[0], started: true };
}

/**
 * 记一次步骤结果。
 * ok → 前进；到末尾置 done。failed/denied → 立刻关门并写原因（失败不静默）。
 * skipped → 前进但不判失败。任何 outcome 都追加一行 plan-log。
 * @returns {{plan:object|null, done:boolean, reason?:string}}
 */
export function recordPlanStep({
  root = '', cfg = {}, at = Date.now(), outcome = '', detail = {}, fsImpl = fs, appendFileImpl = null
} = {}) {
  const atMs = Number(at);
  const now = Number.isFinite(atMs) ? atMs : Date.now();
  const plan = readPlan({ root, cfg, fsImpl });
  if (!plan) return { plan: null, done: false, reason: 'no-plan' };
  if (plan.status !== 'open') return { plan, done: false, reason: 'not-open' };

  const step = plan.steps[plan.stepIndex] ?? null;
  const action = stepAction(step);
  const reason = typeof detail?.reason === 'string' && detail.reason.trim()
    ? detail.reason.trim().slice(0, 200)
    : '';
  const next = { ...plan, updatedAt: now };
  const logRow = {
    at: now, event: 'plan-step', planId: plan.id, arcId: plan.arcId,
    stepIndex: plan.stepIndex, action, outcome: String(outcome ?? ''),
    reason: reason || String(detail?.message ?? '').slice(0, 200)
  };

  let done = false;
  if (outcome === 'ok') {
    next.stepIndex = plan.stepIndex + 1;
    if (next.stepIndex >= next.steps.length) {
      next.stepIndex = next.steps.length - 1;
      next.status = 'done';
      next.finishedAt = now;
      done = true;
    }
  } else if (outcome === 'skipped') {
    next.stepIndex = plan.stepIndex + 1;
    if (next.stepIndex >= next.steps.length) {
      next.stepIndex = next.steps.length - 1;
      next.status = 'done';
      next.finishedAt = now;
      done = true;
    }
  } else if (outcome === 'failed' || outcome === 'denied') {
    // 失败/被拒 = 这条计划到此为止；原因必须留在 plan 上，供下一次挑素材时绕开。
    next.status = 'failed';
    next.reason = reason || outcome;
    next.finishedAt = now;
    done = true;
  } else {
    // 未知 outcome：只留痕，不推进也不关门（不猜调用方想干什么）。
    appendPlanLog({ root, cfg, fsImpl, appendFileImpl, row: logRow });
    return { plan, done: false, reason: 'bad-outcome' };
  }

  appendPlanLog({ root, cfg, fsImpl, appendFileImpl, row: logRow });
  const written = writePlan({ root, cfg, plan: next, fsImpl });
  return {
    plan: next,
    done,
    ...(written.ok ? {} : { reason: written.reason })
  };
}
