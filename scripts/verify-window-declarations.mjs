#!/usr/bin/env node
/**
 * verify-window-declarations.mjs —— 压缩窗口声明体检（2026-11-19 新增）
 *
 * 为什么要有这道门（不是洁癖，是真会炸）：
 *   dsh-world 的压缩阈值算的是「窗口 × thresholdRatio」，而窗口的来源有三级：
 *     ① adapter model 的 contextWindow（运行期从供应商缓存拿，供应商未登录/冷启动就没有）
 *     ② policy.defaultContextWindow（我们写在 cordis.patch.yml 的 modelPolicies 里）
 *     ③ 上游全局默认 1_048_576（dsh-world compaction.js 的 resolvePolicy）
 *   历史上踩的坑：② 没写 → 落回 ③ 的 1M → codearts(262K)/qoder(180K)/kilo(256K)/
 *   zhipu(131K) 这些档的触发点被按 1M 折算，压缩晚到窗口之外 → 超窗报错。
 *   所以每条 modelPolicies 都必须显式声明自己的窗口，别依赖 ③。
 *
 * 口径（单一真源）：窗口取 D:/qq-bridge/config.json > dsh.modelWindows —— 桥接选档
 *   用的就是它；cordis.patch.yml 的 llm-pi-ai.providers 里声明的 contextWindow 优先，
 *   `X-vision/model` 孪生档取源档窗口（同 verify-compaction-policy.mjs 的口径）。
 *
 * 判据：
 *   ① 能解析出窗口的 policy：defaultContextWindow 必须存在且与口径一致（缺失/不等 → 红）
 *   ② 解析不出窗口的 policy：单独点名「窗口未知，未校验」，不算红，但要人工补
 *   ③ 所有 modelPolicies 段都查（桥接会话 compaction-basic + 家会话 world-compaction）
 *
 * 用法：node scripts/verify-window-declarations.mjs [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
// 2026-11-24：patch 含 `!!js` 行，走带 schema 的解析器（见 scripts/lib/cordis-yaml.mjs）。
import { loadCordisYaml } from './lib/cordis-yaml.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const argv = process.argv.slice(2);
const JSON_OUT = argv.includes('--json');
const PATCH = process.env.DSH_PATCH || path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');

if (!fs.existsSync(PATCH)) {
  console.error(`找不到 patch 文件：${PATCH}`);
  process.exit(1);
}
const flat = loadCordisYaml(fs.readFileSync(PATCH, 'utf8')) || [];

// ── 窗口口径 ──
let cfg = null;
try { cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')); } catch { /* 没有 config 就只能用 providers */ }
const windows = {};
const llmBlock = flat.find((x) => x && x.id === 'llm-pi-ai');
const provs = (llmBlock && llmBlock.config && llmBlock.config.providers) || {};
for (const [pid, p] of Object.entries(provs)) {
  for (const m of (Array.isArray(p && p.models) ? p.models : [])) {
    if (m && m.id) windows[`${pid}/${m.id}`] = Number(m.contextWindow) || 0;
  }
}
const mw = (cfg && cfg.dsh && cfg.dsh.modelWindows) || {};
for (const [tier, w] of Object.entries(mw)) {
  if (windows[tier] !== undefined) continue;
  const m = /^(.+)-vision\/(.+)$/.exec(tier);
  if (m && windows[`${m[1]}/${m[2]}`] !== undefined) { windows[tier] = windows[`${m[1]}/${m[2]}`]; continue; }
  windows[tier] = Number(w) || 0;
}

// ── 扫所有 modelPolicies 段 ──
const policies = [];
const scan = (node, blockId) => {
  if (!node || typeof node !== 'object') return;
  const list = Array.isArray(node.modelPolicies) ? node.modelPolicies : null;
  if (list) {
    for (const e of list) {
      if (!e || !e.provider || !e.model) continue;
      policies.push({ block: blockId, tier: `${e.provider}/${e.model}`, ratio: e.thresholdRatio, declared: e.defaultContextWindow });
    }
  }
  for (const v of Object.values(node)) {
    if (Array.isArray(v)) { for (const x of v) scan(x, blockId); }
    else if (v && typeof v === 'object') scan(v, blockId);
  }
};
// 深扫：`- id:` 块、`- insert:` 块、嵌套数组都要能走到（家会话 world-compaction 就在 insert 块里）
const walk = (node, blockId) => {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const x of node) walk(x, blockId);
    return;
  }
  const id = node.id || blockId;
  if (Array.isArray(node.modelPolicies)) {
    for (const e of node.modelPolicies) {
      if (!e || !e.provider || !e.model) continue;
      policies.push({ block: id, tier: `${e.provider}/${e.model}`, ratio: e.thresholdRatio, declared: e.defaultContextWindow });
    }
  }
  for (const v of Object.values(node)) walk(v, id);
};
walk(flat, 'root');

const problems = [];
const unknown = [];
let checked = 0;
for (const p of policies) {
  const w = windows[p.tier];
  if (!w) { unknown.push(p); continue; }
  checked++;
  if (p.declared === undefined || p.declared === null) {
    problems.push({ tier: p.tier, block: p.block, err: `未声明 defaultContextWindow（落回上游全局 ${windows[p.tier] === 0 ? '1_048_576' : '默认'} 会算错触发点）` });
    continue;
  }
  if (Number(p.declared) !== Number(w)) {
    problems.push({ tier: p.tier, block: p.block, err: `defaultContextWindow=${p.declared} 与口径窗口 ${w} 不一致` });
  }
}

const result = { policies: policies.length, checked, unknown: unknown.map((u) => u.tier), problems };
if (JSON_OUT) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`窗口声明体检：${policies.length} 条 policy · 已核 ${checked} 条 · 窗口未知 ${unknown.length} 条 · 问题 ${problems.length} 条`);
  for (const p of problems) console.log(`  ✗ ${p.tier}（${p.block}）：${p.err}`);
  if (unknown.length) console.log(`  ⚠ 窗口未知未校验：${unknown.map((u) => u.tier).join(', ')}`);
  console.log(problems.length ? '  → 有问题，需在 cordis.patch.yml 补/改 defaultContextWindow' : '  ✅ 每条 policy 都带自己的窗口声明');
}
process.exitCode = problems.length ? 1 : 0;
