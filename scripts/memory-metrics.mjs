#!/usr/bin/env node
// 记忆面板 CLI（2026-12-11 晚）——把"记忆到底有没有用"从翻文件变成一条命令。
//
// 用法：
//   node scripts/memory-metrics.mjs            # 人看的
//   node scripts/memory-metrics.mjs --json     # 给控制台/定时任务吃
//   node scripts/memory-metrics.mjs --window=200
//   node scripts/memory-metrics.mjs --fail-on-warn   # 有 warn 就 exit 1（给 CI / 周体检用）
//
// 位置：state 目录默认取 qq-bridge 的 state（与 bridge 同一套约定），也可 --state=<dir>。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { memoryMetrics, healthOf, formatMetrics } from '../src/experience/experience-metrics.js';
import { resolveExperienceConfig } from '../src/experience/experience-core.js';
import { trustReviewStats } from '../src/experience/experience-trust.js';
import { recallUsageStats } from '../src/experience/experience-recall-usage.js';
import { loadExperiences } from '../src/experience/experience-store.js';
import { singleSourceHighTrust } from '../src/experience/experience-corroboration.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};

function resolveStateDir() {
  const explicit = flag('state', '');
  if (explicit) return explicit;
  // 与 bridge 同源：环境变量 > 仓库内 state > 用户目录 .dsh/state
  if (process.env.QQ_BRIDGE_STATE) return process.env.QQ_BRIDGE_STATE;
  const a = path.join(ROOT, 'state');
  if (fs.existsSync(path.join(a, 'experience'))) return a;
  const b = path.join(process.env.USERPROFILE || process.env.HOME || '.', '.dsh', 'state');
  return fs.existsSync(path.join(b, 'experience')) ? b : a;
}

const stateDir = resolveStateDir();
// 注入预算（injectMaxChars）走配置里的 experience 段；读不到就用默认值，
// 这样「每轮注入 ≈x token（预算 y）」那行才有分母可比（2026-12-12）。
function experienceConfig() {
  try {
    const cfgPath = path.join(ROOT, 'config.json');
    const raw = fs.existsSync(cfgPath) ? JSON.parse(fs.readFileSync(cfgPath, 'utf8')) : {};
    return resolveExperienceConfig(raw);
  } catch {
    return resolveExperienceConfig({});
  }
}
// 来源独立性（2026-12-13，ADR-0045）：单来源却高信任的条数——这是"写入端在自吹"的度量。
// 只报数不报警（现在长期是 192/194，报警等于天天红），涨了是信号，跌了是写入端真的拿到第二个来源。
function corroborationStats(dir, ecfg) {
  try {
    const { items } = loadExperiences(dir, ecfg);
    if (!items.length) return null;
    const risky = singleSourceHighTrust(items, { highTrust: 0.75 });
    return { total: items.length, singleHighTrust: risky.length, ratio: Number((risky.length / items.length).toFixed(3)) };
  } catch {
    return null;
  }
}
const ecfg = experienceConfig();
const m = memoryMetrics(stateDir, { window: Number(flag('window', 500)), ecfg, trust: trustReviewStats(stateDir), reuse: recallUsageStats(stateDir), corroboration: corroborationStats(stateDir, ecfg) });
const h = healthOf(m);

if (args.includes('--json')) {
  process.stdout.write(JSON.stringify({ stateDir, metrics: m, health: h }, null, 2) + '\n');
} else {
  process.stdout.write(`记忆面板 · ${stateDir}\n` + formatMetrics(m, h) + '\n');
  if (m.top.length) {
    process.stdout.write('净分最高的几条（repeat - bad）：\n');
    for (const t of m.top) process.stdout.write(`  ${t.score >= 0 ? '+' : ''}${t.score}  ${t.id}  r${t.repeat}/b${t.bad}\n`);
  }
}

if (args.includes('--fail-on-warn') && h.level === 'warn') process.exit(1);