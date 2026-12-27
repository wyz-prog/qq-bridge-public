#!/usr/bin/env node
/**
 * 注入预算对照（只读，2026-12-14，参 DSH 生态插件 dsh-engram 的口径）
 *
 * 为什么做：dsh-engram 把注入块压到默认 700 字符 ≈175 token，一条记忆一行，
 * 并按会话冻结（请求前缀 byte-stable，利于上游 KV 缓存复用）；engramory 则给索引起
 * 200 行 / 25KB 硬上限、超限写入落盘前就拦。我们这边注入是"整条 scene+action"，
 * 没有预算口径，也没有前缀稳定性口径——先把现在的体量量出来，再决定要不要跟。
 *
 * 用法：node scripts/memory-inject-budget.mjs [--json] [--limit=4]
 */
import path from 'node:path';
import { loadExperiences, liveAt } from '../src/experience/experience-store.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, '..');
const argv = process.argv.slice(2);
const flag = (n, d = '') => {
  const hit = argv.find((a) => a.startsWith(`--${n}=`));
  return hit ? hit.slice(n.length + 3) : d;
};
const asJson = argv.includes('--json');
const limit = Math.max(1, Number(flag('limit', 4)) || 4);

const { items } = loadExperiences(path.join(ROOT, 'state'), EXPERIENCE_DEFAULTS);
const live = items.filter((i) => liveAt(i) && i.noInject !== true && i.layer !== 'observe');
const lens = live.map((i) => String(i.scene || '').length + String(i.action || '').length);
lens.sort((a, b) => a - b);
const sum = lens.reduce((a, b) => a + b, 0);
const avg = live.length ? sum / live.length : 0;
const p90 = lens.length ? lens[Math.floor(lens.length * 0.9)] : 0;
const perInject = Math.round(avg * limit);
const tokens = Math.round(perInject / 1.7); // 中文粗估：约 1.7 字符/token
const engramBudgetChars = 700;
const fitUnderEngram = Math.max(0, Math.floor(engramBudgetChars / Math.max(1, avg)));

const out = {
  live: live.length, limit, avgChars: Math.round(avg), p90Chars: p90, perInjectChars: perInject,
  perInjectTokens: tokens, engramBudgetChars, fitUnderEngram, budgetHeadroom: engramBudgetChars - perInject
};
if (asJson) {
  console.log(JSON.stringify(out));
} else {
  console.log(`注入预算：可注入 ${out.live} 条 · 条目均值 ${out.avgChars} 字（p90 ${out.p90Chars}）· 每次 ${limit} 条约 ${out.perInjectChars} 字 ≈ ${out.perInjectTokens} token`);
  console.log(`对照 dsh-engram：注入块 700 字 ≈175 token、一条一行 → 我们按整条注，同样预算能放 ${fitUnderEngram} 条，当前 ${limit} 条${out.budgetHeadroom >= 0 ? `还有 ${out.budgetHeadroom} 字余量` : `超出 ${-out.budgetHeadroom} 字`}`);
}
