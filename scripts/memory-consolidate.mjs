#!/usr/bin/env node
// 记忆修正层 CLI —— staged 裁决：stage（写报告，不动账本）→ list → accept / restore / discard。
// 用法：
//   node scripts/memory-consolidate.mjs --stage --ops=ops.json [--key=private:1] [--dry-run]
//   node scripts/memory-consolidate.mjs --list
//   node scripts/memory-consolidate.mjs --accept=<stage-id> [--types=add,merge] [--min-confidence=0.7] [--only=op-1,op-2]
//   node scripts/memory-consolidate.mjs --restore=<stage-id>
//   node scripts/memory-consolidate.mjs --discard=<stage-id>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  parseConsolidateReply, validateOperations, stageConsolidation,
  acceptStaged, restoreStaged, discardStaged, listStaged,
  sleepFilePath, buildConsolidatedBlock, textId, filterLifeEpisodes
} from '../src/memory/memory-consolidate-lib.js';
import { bailianChat } from '../src/bailian-api.js';

const ROOT = process.cwd();
const STATE = path.join(ROOT, 'state');
const arg = (name, d = '') => {
  const hit = process.argv.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : d;
};
const has = (name) => process.argv.includes(`--${name}`);

function reportStage(st) {
  console.log(`[memory-consolidate] staged ${st.id}  key=${st.key || '(none)'}  操作 ${st.operations.length} 条`);
  for (const [i, o] of st.operations.entries()) {
    console.log(`  ${String(o.id || `op-${i + 1}`).padEnd(5)} ${o.op.padEnd(8)} conf=${o.confidence}  ${o.text.slice(0, 40)}`);
    if (o.targetId) console.log(`         → target ${o.targetId}`);
  }
}

async function main() {
  if (has('list')) {
    const rows = listStaged(STATE);
    console.log(`[memory-consolidate] staged 报告 ${rows.length} 个`);
    for (const r of rows) console.log(`  ${r.id}  ${r.status}  ${r.key || ''}  ${r.count} 条  ${r.createdAt}`);
    return;
  }
  if (arg('accept')) {
    const id = arg('accept');
    const types = arg('types') ? arg('types').split(',').map(s => s.trim()) : null;
    const only = arg('only') ? arg('only').split(',').map(s => s.trim()) : null;
    const r = acceptStaged(STATE, id, { types, only, minConfidence: Number(arg('min-confidence', '0')) });
    console.log(`[memory-consolidate] accept ${id}：应用 ${r.applied} / 跳过 ${r.skipped} / 共 ${r.total}`);
    if (!has('json')) console.log(buildConsolidatedBlock(STATE));
    return;
  }
  if (arg('restore')) {
    const r = restoreStaged(STATE, arg('restore'));
    console.log(`[memory-consolidate] restore ${r.id}：回到 staged 前快照`);
    return;
  }
  if (arg('discard')) {
    const r = discardStaged(STATE, arg('discard'));
    console.log(`[memory-consolidate] discard ${r.id}`);
    return;
  }

  if (!has('stage')) {
    console.log('用法：--stage --ops=ops.json | --list | --accept=<id> | --restore=<id> | --discard=<id>');
    return;
  }

  let ops = [];
  let input = '';
  const opsFile = arg('ops');
  if (opsFile) {
    ops = parseConsolidateReply(fs.readFileSync(opsFile, 'utf8'));
    input = fs.readFileSync(opsFile, 'utf8');
  } else {
    // 无 ops 文件时调模型现产：读人生线 + 最近对话 + 现有账本当素材。
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
    const sc = cfg.experience?.sleepReflect || {};
    const store = JSON.parse(fs.readFileSync(sleepFilePath(STATE), 'utf8'));
    const life = JSON.parse(fs.readFileSync(path.join(STATE, 'life-line', 'store.json'), 'utf8'));
    const { episodes: cleanEps, dropped } = filterLifeEpisodes(life.episodes || []);
    if (dropped.length) console.log(`[memory-consolidate] 滤掉 ${dropped.length} 条工作笔记污染（不进她的经历）`);
    const episodes = cleanEps.slice(-20).map(e => e.what || e.summary || '').filter(Boolean).join('\n');
    const input = `【我经历过的事】\n${episodes}\n\n【我最近想通的】（方括号里是 targetId，只能引用这里的整句）\n${(store.insights || []).map(i => `[${textId(i.text)}] ${i.text}`).join('\n')}`;
    const res = await bailianChat({
      model: sc.model || 'qwen-flash',
      system: '你在整理一个角色的自我认知。只输出 JSON：{"operations":[{"op":"add|merge|replace|reverse","targetId":"旧洞察原文或id","text":"新结论","kind":"habit|relation|perspective","confidence":0.0-1.0,"evidence":"素材里逐字出处"}]}。op 含义：add=新增洞察；merge=合并到旧洞察；replace=替换旧洞察的陈旧值；reverse=立场反转（现在改主意了）。targetId 必须是【我最近想通的】里方括号内的 id（如 t-abc123def456），只能引用这批洞察，不许引用【我经历过的事】里的句子。evidence 必须逐字出自素材，不许编。最多 5 条。',
      prompt: '素材：\n' + input + '\n\n只输出 JSON。',
      maxTokens: 1200, temperature: 0, timeoutMs: 120000, log: (...a) => console.log('[chat]', ...a)
    });
    ops = parseConsolidateReply(res?.text);
    if (res?.usage) console.log('[memory-consolidate] 真实 token：', JSON.stringify(res.usage));
  }
  if (!ops.length) { console.log('[memory-consolidate] 模型没产出操作，退出'); return; }

  const store = JSON.parse(fs.readFileSync(sleepFilePath(STATE), 'utf8'));
  const { kept, dropped } = validateOperations(ops, input || '', { minConfidence: 0.65 }, store.insights || []);
  console.log(`[memory-consolidate] 落地校验：保留 ${kept.length} / 丢弃 ${dropped.length}`);
  for (const d of dropped) console.log(`  丢弃 ${d.op} ${d.text.slice(0, 30)} (${d.reason})`);
  if (!kept.length) return;
  if (has('dry-run')) { reportStage({ id: '(dry-run)', key: arg('key'), operations: kept }); return; }
  const st = stageConsolidation(STATE, kept, { key: arg('key'), reason: arg('reason', 'community-consolidate') });
  reportStage(st);
  console.log(`[memory-consolidate] 主账本未动。裁决：node scripts/memory-consolidate.mjs --accept=${st.id}`);
}

main().catch(e => { console.error('[memory-consolidate] 失败：', e?.message ?? e); process.exit(1); });
