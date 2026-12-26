#!/usr/bin/env node
// lib-asar-patches.mjs — app.asar 的补丁规则清单（唯一真源，2026-12-02）。
//
// 为什么单独一个清单文件：这套补丁有三个消费者 —— 两个 apply 脚本（写回）
// 与 restart-dsh-when-idle.mjs 的自检（判断「要不要重启」）。
// 规则若各写一份，改一处忘一处就是「补丁打了但没生效」「自检说不用重启但补丁没打」
// 这类静默失效。清单只此一份，三处都 import 它。
//
// 规则用「片段组」（groups）表达：每组是一对**等长**的 from/to。
//   · 官方原样 = 每组都命中 from
//   · 已打补丁 = 每组都命中 to
//   · 混合/未知 = 组间不一致（上游改写了这段代码）→ 拒绝执行，不猜。
//
// 为什么必须等长：asar 是「header + 定长数据区」，长度变化会让后面所有条目的 offset 失效。
import fs from 'node:fs';
import { readHeader, readEntryBuffer, contentHash, countOf } from './lib-asar-patch.mjs';

// ── 规则 1：切断「切模型顺手改写部署默认模型」────────────────────────────────
// 官方原样（69 字节）：selectModel 里那次 fire-and-forget 的默认模型回写。
// 打补丁后（同样 69 字节）：只 await 一个已 resolve 的 promise，.catch 链保持可用但不写盘。
// initializeDefaultModel() 里的 await ...saveSelection(selection) 一字不动 —— 那是正当写入。
const DM_ORIGINAL = 'this.ctx.agentDefaultModel.saveSelection(selected).catch((error) => {';
const DM_COMMENT = '/* default untouched */';
const DM_TAIL = '.catch((error) => {';
const DM_HEAD = 'Promise.resolve(void 0)';
function dmPatched() {
  const budget = Buffer.byteLength(DM_ORIGINAL) - Buffer.byteLength(DM_TAIL);
  const body = DM_HEAD + ' ' + DM_COMMENT;
  const gap = budget - Buffer.byteLength(body);
  if (gap < 0) throw new Error('替换文本太长（' + budget + ' 字节预算装不下 ' + Buffer.byteLength(body) + '）');
  return body + ' '.repeat(gap) + DM_TAIL;
}

export const RULES = [
  {
    id: 'defaultmodel',
    tag: 'defaultmodel',
    entry: ['dsh', 'node_modules', '@deepseek-ai', 'dsh-api-session-controller', 'lib', 'index.js'],
    groups: [{ from: DM_ORIGINAL, to: dmPatched() }],
    describe: '切断 DSH 回写部署默认模型（provider/model 不会被会话切档冲掉）',
  },
  {
    id: 'effort',
    tag: 'effort',
    entry: ['dsh', 'node_modules', '@deepseek-ai', 'dsh-llm-deepseek', 'lib', 'index.js'],
    groups: [
      { from: ': HIGH_REASONING_EFFORT\n', to: ': LOW_REASONING_EFFORT \n' },
      { from: ': "high");', to: ': "low" );' },
    ],
    describe: '推理等级缺省 high 改 low（router/loomy-glm 动态供应商不声明 reasoningEffort）',
  },
];

/**
 * 判定某条规则在当前 asar 里的状态。
 * @returns {{ id, state: 'patched'|'official'|'mixed', hash, hits: Array }}
 *   state=mixed 表示片段组之间不一致 —— 上游改写了这段代码，**不要猜**。
 */
export function ruleStatus(rule, asarPath, fd, json, baseOffset) {
  const { buf } = readEntryBuffer(fd, json, baseOffset, rule.entry);
  const src = buf.toString('utf8');
  const hits = rule.groups.map((g) => ({
    from: countOf(src, g.from),
    to: countOf(src, g.to),
  }));
  const allOfficial = hits.every((h) => h.from === 1 && h.to === 0);
  const allPatched = hits.every((h) => h.from === 0 && h.to === 1);
  const state = allPatched ? 'patched' : allOfficial ? 'official' : 'mixed';
  return { id: rule.id, state, hash: contentHash(buf), hits, buf, src };
}

/** 一次性拿到全部规则的状态。 */
export function allRuleStatus(asarPath, rules = RULES) {
  const fd = fs.openSync(asarPath, 'r');
  try {
    const { json, baseOffset } = readHeader(fd);
    return rules.map((rule) => ruleStatus(rule, asarPath, fd, json, baseOffset));
  } finally {
    fs.closeSync(fd);
  }
}
