// 身份漂移快照探针（P1，2026-12-08）
// 借鉴 CONTEXTECHO 2605.24279：snapshot-then-probe —— 拍上下文快照、探测身份、不扰动主会话。
// 复用 S3/P0/P2 的 buildIdentityFacts + renderIdentityAnchor，不重复造轮子、不复制文案。
// 红线：只读现网——快照写临时目录、用完即删；同输入两次输出逐字一致（确定性）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildIdentityFacts, identityFactsToState } from './identity-facts.mjs';
import { renderIdentityAnchor } from './identity-anchor.mjs';

function readEvents(file) {
  try {
    const txt = fs.readFileSync(String(file ?? ''), 'utf8');
    return txt.split('\n').filter(Boolean).flatMap((line) => {
      try { return [JSON.parse(line)]; } catch { return []; } // 坏行跳过（事件日志纪律）
    });
  } catch {
    return []; // 缺文件/坏文件降级：空快照，不抛
  }
}

/**
 * 按事件切片渲染锚点快照，输出身份四维曲线。
 * @param {string} eventsFile runtime-events.jsonl 路径
 * @param {object} [opts] sliceSize=每片事件数（默认1）、now=显式时钟（不传则不判 stale）
 * @returns {{snapshots:Array, drift:object, ok:boolean}}
 */
export function buildIdentityDrift(eventsFile, opts = {}) {
  const sliceSize = Math.max(1, Number(opts?.sliceSize) || 1);
  const now = Number.isFinite(Number(opts?.now)) ? Number(opts.now) : null;
  const events = readEvents(eventsFile);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-drift-snap-'));
  const snapshots = [];
  try {
    const snapFile = path.join(tmp, 'events.jsonl');
    for (let i = 0; i < events.length; i += sliceSize) {
      // 累积切片：第 i+sliceSize 条为止的真相源快照（模拟"当时读到的事实"）。
      const upto = Math.min(i + sliceSize, events.length);
      fs.writeFileSync(snapFile, events.slice(0, upto).map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
      let facts = [];
      try { facts = buildIdentityFacts(snapFile, now === null ? undefined : { now }); } catch { facts = []; }
      const state = identityFactsToState(facts);
      const line = renderIdentityAnchor(state);
      const venueFact = facts.find((f) => f.predicate === '此刻在');
      const place = venueFact?.object || '';
      snapshots.push({
        index: snapshots.length,
        at: Number(events[upto - 1]?.at) || 0,
        venue: venueFact?.venue || '',
        line,
        dims: {
          self: /我是小吉/.test(line),
          place,
          // 2026-12-16：原来判 /同一个小吉/ —— 那是锚点里的一句表态词，锚点去台词化后被删。
          // 拿台词当身份指标本来就不对（arXiv 2606.11502：角色口吻能稳定产出，却不动内部表征）。
          // 改成测事实：自称与真相源里的名字一致，且没退化成助手/第三方口吻。
          role: !!String(state?.identity || '').trim()
            && new RegExp(`我是${String(state.identity).trim()}`).test(line)
            && !/assistant|AI助手|语言模型|此刻的她/i.test(line),
          tone: /我/.test(line) && !/此刻的她/.test(line)
        }
      });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true }); // 用完即删，不留痕
  }
  const places = snapshots.map((s) => s.dims.place);
  const drift = {
    placeChanges: places.slice(1).filter((p, i) => p !== places[i]).length,
    firstPlace: places[0] || '',
    lastPlace: places[places.length - 1] || ''
  };
  const ok = snapshots.length > 0 && snapshots.every((s) => s.dims.self && s.dims.role && s.dims.tone && s.dims.place);
  return { snapshots, drift, ok };
}

/**
 * CLI/ops 入口：纯只读，返回曲线；不写任何现网文件。
 */
export function runDriftProbe(opts = {}) {
  return buildIdentityDrift(opts.eventsFile, opts);
}
