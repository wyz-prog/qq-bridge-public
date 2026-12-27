/**
 * DSH 启动诊断插件 v4 —— 专攻「30 个 <no fiber> entry 到底是谁」。
 *
 * v3.2 已确认：
 *   - 白屏 68.4s，workspace 卡 64.8s
 *   - 30 个 entry 永久 <no fiber>，316s 后仍 239/269
 *   - tree.import 只触发 11 次，与这 30 个 entry 完全对不上
 *
 * v4 要回答的问题：
 *   Q1 这 30 个 entry 的完整身份（id / name / 父节点 / 是否 group 容器 / options 全貌）
 *   Q2 它们的 fiber 是不是真的 undefined，还是被某种「惰性 fiber」隐藏了
 *   Q3 它们在 EntryTree 里的层级位置 —— 是不是某个未激活 group 的子节点
 *   Q4 entry 上有没有 _initTask / inertia 之类的内部状态字段
 *
 * 全部只读，不改 DSH 任何行为。
 */

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

let OUT = '/home/user\\.dsh\\logs\\boot-timeline.log';
try {
  if (process.env.DSH_BOOT_TIMELINE_OUT) OUT = process.env.DSH_BOOT_TIMELINE_OUT;
} catch { /* 忽略 */ }
const T0 = Date.now();

const STATE_NAME = { 0: 'PENDING', 1: 'LOADING', 2: 'ACTIVE', 3: 'FAILED', 4: 'DISPOSED', 5: 'UNLOADING' };

function record(line) {
  const ms = String(Date.now() - T0).padStart(7, ' ');
  try {
    appendFileSync(OUT, `[+${ms}ms][pid ${process.pid}] ${line}\n`, 'utf8');
  } catch { /* 忽略 */ }
}

/** 安全地把任意值渲染成短字符串，绝不抛错 */
function safe(v, depth = 2) {
  try {
    if (v === null) return 'null';
    if (v === undefined) return 'undefined';
    const t = typeof v;
    if (t === 'string') return JSON.stringify(v.slice(0, 120));
    if (t === 'number' || t === 'boolean') return String(v);
    if (t === 'function') return `[fn ${v.name || 'anon'}]`;
    if (depth <= 0) return `[${Array.isArray(v) ? 'array' : 'object'}]`;
    if (Array.isArray(v)) {
      const items = v.slice(0, 6).map((x) => safe(x, depth - 1));
      return `[${items.join(', ')}${v.length > 6 ? `, …共${v.length}` : ''}]`;
    }
    const ks = Object.keys(v).slice(0, 8);
    const pairs = ks.map((k) => `${k}=${safe(v[k], depth - 1)}`);
    return `{${pairs.join(', ')}${Object.keys(v).length > 8 ? ', …' : ''}}`;
  } catch {
    return '[unrenderable]';
  }
}

export const name = 'dsh-boot-timeline';

export function apply(ctx) {
  try { mkdirSync(dirname(OUT), { recursive: true }); } catch { /* 忽略 */ }

  record(`=== boot-timeline armed v4（entry 身份深挖）pid=${process.pid} ===`);

  let dumped = false;

  /** 核心：把 entries() 里每个 entry 的内部结构扒干净 */
  const dumpEntries = (tag) => {
    try {
      const loader = ctx.loader;
      if (!loader || typeof loader.entries !== 'function') {
        record(`[${tag}] loader.entries 不可用`);
        return;
      }
      const all = [...loader.entries()];
      record(`[${tag}] entries() 共 ${all.length} 个`);

      // 先看 Entry 类本身有哪些自有属性名，确定可读字段
      if (all.length > 0 && !dumpEntries.probed) {
        dumpEntries.probed = true;
        const keys = new Set();
        for (const e of all.slice(0, 5)) for (const k of Object.keys(e)) keys.add(k);
        record(`[${tag}] Entry 实例自有属性: ${[...keys].join(', ')}`);
        const proto = Object.getPrototypeOf(all[0]);
        const pk = Object.getOwnPropertyNames(proto).filter((k) => !['constructor'].includes(k));
        record(`[${tag}] Entry 原型方法: ${pk.join(', ')}`);
      }

      const noFiber = [];
      const byState = {};
      for (const e of all) {
        const f = e.fiber;
        if (f === undefined) { noFiber.push(e); continue; }
        const s = STATE_NAME[f.state] ?? String(f.state);
        (byState[s] ??= []).push(e);
      }
      record(`[${tag}] state 分布: ${Object.entries(byState).map(([k, v]) => `${k}=${v.length}`).join(' ')}  无fiber=${noFiber.length}`);

      if (noFiber.length === 0) { record(`[${tag}] ✅ 没有 <no fiber> entry`); return; }

      record(`[${tag}] ── 无 fiber entry 明细（${noFiber.length} 个）──`);
      for (const e of noFiber) {
        const id = (() => { try { return e.options?.id ?? e.id ?? '?'; } catch { return '?'; } })();
        const nm = (() => { try { return e.options?.name ?? '?'; } catch { return '?'; } })();
        const parent = (() => {
          try { return e.parent ? (e.parent.options?.id ?? e.parent.id ?? '(有parent无id)') : '(无parent)'; } catch { return '?'; }
        })();
        const initTask = (() => {
          try { return e._initTask === undefined ? 'undefined' : (e._initTask && typeof e._initTask.then === 'function' ? 'Promise' : typeof e._initTask); } catch { return '?'; }
        })();
        const hasInertia = (() => { try { return e.inertia !== undefined ? 'yes' : 'no'; } catch { return '?'; } })();
        const idx = (() => { try { return e.options?.config !== undefined ? '有config' : '无config'; } catch { return '?'; } })();
        const dis = (() => { try { return e.options?.disabled === true ? 'disabled=true' : (e.options?.disabled === undefined ? '' : `disabled=${safe(e.options.disabled)}`); } catch { return '?'; } })();
        record(`   id=${id}  name=${nm}  parent=${parent}  _initTask=${initTask}  inertia=${hasInertia}  ${idx}  ${dis}`);
      }

      // 额外：把 group 类型容器 entry 单独列出，看无 fiber 的 entry 是否都挂在某个 group 下
      const parents = new Map();
      for (const e of noFiber) {
        const pk = (() => { try { return e.parent ? (e.parent.options?.id ?? e.parent.id ?? '?') : '(root)'; } catch { return '?'; } })();
        parents.set(pk, (parents.get(pk) ?? 0) + 1);
      }
      record(`[${tag}] 无 fiber entry 的父节点分布: ${[...parents].map(([k, v]) => `${k}×${v}`).join(', ')}`);
    } catch (err) {
      record(`[${tag}] dumpEntries 异常: ${String(err?.message ?? err).slice(0, 200)}`);
    }
  };

  // 启动 70 秒后（白屏已结束、workspace 已 ACTIVE）扒一次
  const t1 = setTimeout(() => { dumpEntries('t+70s'); dumped = true; }, 70_000);
  t1.unref?.();
  // 再在 150 秒补一次，确认不是「正在加载中」的假象
  const t2 = setTimeout(() => { dumpEntries('t+150s'); }, 150_000);
  t2.unref?.();

  ctx.effect(() => () => {
    clearTimeout(t1); clearTimeout(t2);
    if (!dumped) dumpEntries('dispose前');
  }, 'boot-timeline.v4.timers()');
}
