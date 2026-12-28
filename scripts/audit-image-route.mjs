#!/usr/bin/env node
// audit-image-route.mjs —— 只读审计：模型链上每一档，遇到图片时到底会拿到什么。
//
// 起因（2026-11-17）：老大反复问「看不到图的那几个模型怎么办」。
// 之前只能翻日志猜——`[vision]` 那几行说的是"有没有打开 ✓ 识图"，
// 不等于"这一轮真把原图/采样/转述给了它"。判定散在四处：
//   · visionCapable 白名单（实测能直读）
//   · cordis.patch.yml 的 wrappedProviders（声明了孪生）
//   · VISION_TWIN_MISSING（DSH 亲口说没有孪生）
//   · visionBlind（实测喂图必挂：officeace / codearts）
// 四个条件叠起来才是真相，人脑推容易漏。本脚本按 bridge.js 里 canReceiveImages 的
// 同一套口径复算一遍，输出一张表：
//   原图   = 真能看见（白名单直读，或孪生 route 可用）
//   网格   = 收不下原图 → 给像素网格（文字采样，模型自己读）
//   转述   = 网格也做不出来才退 Agnes
//
// 用法: node scripts/audit-image-route.mjs [--json]
// 不改任何东西，纯读 config.json + profile 配置 + /api/model-chain。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const AS_JSON = process.argv.includes('--json');

const media = cfg.socialV2?.media || {};

// ── 与 bridge.js 同口径的四份判据 ────────────────────────────────────────
const visionCapable = new Set(
  (Array.isArray(media.imageDescribe?.visionCapable) ? media.imageDescribe.visionCapable : [])
    .map((s) => String(s).trim()).filter(Boolean)
);
const blind = new Set(
  (Array.isArray(media.imageDescribe?.visionBlind) ? media.imageDescribe.visionBlind : [])
    .map((s) => String(s).trim()).filter(Boolean)
);
const BLIND_DEFAULT = ['officeace/openpangu-2.1-pro', 'codearts/openpangu-2.0-pro'];
const blindEffective = blind.size ? blind : new Set(BLIND_DEFAULT);

// wrappedProviders 只影响"有没有声明孪生"，且 DSH 侧可能没注册（VISION_TWIN_MISSING 是运行时状态，
// 这份只读审计看不到，所以对"声明了孪生"的档标注「需运行时确认」）。
function readWrapped() {
  const p = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');
  const out = [];
  if (!fs.existsSync(p)) return out;
  const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
  let inBlock = false;
  let cur = null;
  for (const line of lines) {
    if (/^\s*wrappedProviders:\s*$/.test(line)) { inBlock = true; continue; }
    if (!inBlock) continue;
    if (/^\s*-\s+provider:\s*(\S+)\s*$/.test(line)) {
      cur = { provider: RegExp.$1, models: null };
      out.push(cur);
      continue;
    }
    if (cur && /^\s*-\s+([\w.\-/]+)\s*$/.test(line)) {
      if (!cur.models) cur.models = [];
      cur.models.push(RegExp.$1);
      continue;
    }
    if (/^\s*-\s+id:/.test(line) || /^\S/.test(line)) { inBlock = false; cur = null; }
  }
  return out;
}
const wrapped = readWrapped();

function declaredTwin(provider, model) {
  const w = wrapped.find((x) => x.provider === provider);
  if (!w) return false;
  if (!w.models || !w.models.length) return true; // 整个 provider 都包装
  return w.models.includes(model);
}

/** 这一档遇到图片会拿到什么。口径与 bridge.js canReceiveImages + convertImagesToText 一致。 */
function routeOf(tier) {
  const [provider, ...rest] = String(tier).split('/');
  const model = rest.join('/');
  if (visionCapable.has(tier) || visionCapable.has(model)) {
    return { route: '原图', why: 'visionCapable 白名单：实测能直读图' };
  }
  if (blindEffective.has(tier)) {
    return { route: '像素网格', why: '实测喂图必挂（attachment-invalid），给网格才不会整轮失败' };
  }
  if (declaredTwin(provider, model)) {
    return { route: '原图', why: `${provider}-vision 已声明孪生（需运行时确认 DSH 真注册了；注册失败则本轮退回普通档，图会被拒）` };
  }
  return { route: '像素网格', why: '没有孪生 route，物理收不下原图' };
}

// ── 取链 ────────────────────────────────────────────────────────────────
async function fetchChains() {
  const port = cfg.consolePort || 3100;
  const res = await fetch(`http://127.0.0.1:${port}/api/model-chain`, {
    headers: { 'x-console-token': cfg.consoleToken || '' },
  });
  if (!res.ok) throw new Error(`/api/model-chain HTTP ${res.status}`);
  const j = await res.json();
  return (j.profiles || []).map((p) => ({
    id: p.id,
    label: p.label,
    tiers: (p.tiers || []).map((t) => t.tier),
  }));
}

const chains = await fetchChains();
const gridCfg = media.pixelGrid || {};
const gridOn = gridCfg.enabled !== false;

if (AS_JSON) {
  console.log(JSON.stringify({
    pixelGrid: { enabled: gridOn, cols: gridCfg.cols ?? 48, mode: gridCfg.mode || 'full' },
    visionCapable: [...visionCapable],
    visionBlind: [...blindEffective],
    wrapped,
    chains: chains.map((c) => ({
      ...c,
      tiers: c.tiers.map((t) => ({ tier: t, ...routeOf(t) })),
    })),
  }, null, 2));
} else {
  console.log(`像素网格：${gridOn ? '开' : '关'}（cols=${gridCfg.cols ?? 48} mode=${gridCfg.mode || 'full'}）`);
  console.log(`白名单直读：${visionCapable.size ? [...visionCapable].join(', ') : '（空 —— 所有档都按"看不见"处理）'}`);
  console.log(`喂图必挂：${[...blindEffective].join(', ')}`);
  console.log(`声明了孪生：${wrapped.map((w) => w.provider + (w.models ? '(' + w.models.join('/') + ')' : '(全部)')).join(' ') || '（读不到 cordis.patch.yml）'}`);
  console.log('');
  for (const c of chains) {
    console.log(`── ${c.label} (${c.id})`);
    for (const t of c.tiers) {
      const r = routeOf(t);
      console.log(`   ${r.route === '原图' ? '🟢' : '🟡'} ${t.padEnd(38)} → ${r.route.padEnd(4)} ${r.why}`);
    }
  }
  console.log('');
  console.log('图例：🟢 原图 = 模型真看见像素；🟡 网格 = 收到原图的量化采样（模型自己读，非转述）。');
  console.log('      网格都生成失败时才会退到 Agnes 转述兜底。');
}
