#!/usr/bin/env node
// 「✓ 识图」twin route 只读探查（2026-11-05）
//
// dsh-vision-router v3.1.1 的 autoWrapProviders 默认 true，会给每个 live provider
// 注册一个 `<provider>-vision` 孪生 route。桥接把会话 selectModel 过去 = 勾上识图按钮。
// 插件升级 / 换 provider / 关掉 autoWrapProviders 都可能让 twin 消失，届时桥接会
// 自动退回普通档（不勾识图）。跑这个脚本可以一键确认链路还在不在。
//
// 用法：node scripts/probe-vision-routes.mjs
// 只读：只调用 session.modelCatalog，不改任何会话/模型状态，不打印任何 token / key。
//
// ⚠️ 端口坑（2026-11-05 实踩）：config.json 的 dsh.baseUrl 是 DSH 当前 API 端口，
// detectDshListeningPort() 有时探到另一个 DSH 子进程（实测探到 7788，那个端口的
// /api/session/modelCatalog 是 404），**不要拿它覆盖 baseUrl**。先按 config 快照试，
// 失败再考虑探测端口；本脚本只按快照走，如实报失败。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// 2026-11-24：patch 含 `!!js` 行，走带 schema 的解析器（见 scripts/lib/cordis-yaml.mjs）。
import { loadCordisYaml } from './lib/cordis-yaml.mjs';
import { NodeApiClient, unwrap } from '../src/dsh/dsh-client.js';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const BASE = cfg.dsh?.baseUrl;
if (!BASE) { console.error('config.json 里没有 dsh.baseUrl'); process.exit(2); }

const api = new NodeApiClient(BASE, undefined, {
  token: '',
  tokenExplicit: false,
  header: cfg.dsh.authHeader,
  prefix: cfg.dsh.authPrefix,
  allowRemote: false,
});

let catalog;
// 2026-12-19（DSH 0.3）：旧 RPC session.modelCatalog / session.models 都回 404，0.3 是 models.catalog。
// 三档按新→旧依次试，谁先成功用谁（与 src/bridge-fetch-model-catalog.js 同一口径）。
async function fetchCatalog(client, name) {
  for (const route of ['models.catalog', 'session.modelCatalog', 'session.models']) {
    try {
      const v = unwrap(await client.callUnary(route, {}), route);
      if (v) return v;
    } catch { /* 试下一条 */ }
  }
  return null;
}
try {
  catalog = await fetchCatalog(api, 'session.modelCatalog');
  if (!catalog) throw new Error('三条模型目录 RPC 全部失败（models.catalog / session.modelCatalog / session.models）');
} catch (e) {
  // 2026-12-01：DSH 重启换端口的那几秒里，config.json 里还是上一轮端口，脚本就会假红
  // （20:07 的审计里这条就是这么红的）。重读一次 config.json，端口变了就按新值重试一次。
  let fresh = null;
  try { fresh = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')); } catch { /* 读不到就按原判 */ }
  const freshBase = fresh?.dsh?.baseUrl;
  let retried = null;
  if (freshBase && freshBase !== BASE) {
    const api2 = new NodeApiClient(freshBase, undefined, {
      token: '',
      tokenExplicit: false,
      header: fresh.dsh.authHeader,
      prefix: fresh.dsh.authPrefix,
      allowRemote: false,
    });
    try { retried = await fetchCatalog(api2, 'session.modelCatalog'); } catch { retried = null; }
    if (retried) console.log(`↻ 端口换了（${BASE} → ${freshBase}），按 config.json 的新值重试成功`);
  }
  if (!retried) {
    console.error(`拿不到模型目录（${BASE}）：${String(e?.message ?? e).slice(0, 160)}`);
    console.error('若 DSH 刚重启换过端口，先确认桥接已 resync 并回写 config.json 里的 dsh.baseUrl。');
    process.exit(1);
  }
  catalog = retried;
}

const groups = Array.isArray(catalog?.groups) ? catalog.groups : [];
const ids = new Set(groups.map((g) => String(g?.id ?? '')).filter(Boolean));
const twins = [...ids].filter((id) => id.endsWith('-vision')).sort();
console.log(`DSH 模型目录：${BASE} · ${groups.length} 个 provider · ${twins.length} 个识图 twin`);
console.log(`twin routes：${twins.join(', ') || '(none)'}`);

const chain = Array.isArray(cfg.dsh?.modelChain) ? cfg.dsh.modelChain : [];
const providers = [...new Set(chain.map((t) => String(t?.provider || '')).filter(Boolean))];
const suffix = String(cfg.socialV2?.media?.visionWrapper?.routeSuffix || '-vision');

// 哪些 provider 本来就该有孪生：只认 vision-router 插件自己声明的 wrappedProviders。
// 2026-11-17 补：链尾 our-free-model 是插件自起的免费聚合网关，压根不在白名单里 ——
// 它没有 -vision 属于「本来就不会有」，不是插件没加载。旧版把链上所有 provider 都要求有孪生，
// 一加这种档就永久红，反而掩盖真正的「wrapped 档孪生掉了」。
const PATCH_PATH = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');
let wrapped = null;
try {
  const flat = loadCordisYaml(fs.readFileSync(PATCH_PATH, 'utf8'));
  const vr = (Array.isArray(flat) ? flat : []).find((x) => x && x.id === 'vision-router');
  if (vr) {
    wrapped = new Set();
    for (const wp of vr?.config?.wrappedProviders || []) {
      const pid = String(wp?.provider || '').trim();
      if (pid) wrapped.add(pid);
    }
  }
} catch (e) {
  console.log(`（读不到 vision-router 白名单：${String(e?.message ?? e).slice(0, 80)}；按旧口径要求所有链上 provider 都有孪生）`);
}

console.log(`\n模型链 ${chain.length} 档 / ${providers.length} 个 provider，twin 后缀 ${suffix}：`);
let missing = 0;
for (const p of providers) {
  const twin = `${p}${suffix}`;
  const ok = ids.has(twin);
  if (wrapped && !wrapped.has(p)) {
    console.log(`  ${twin.padEnd(28)} ➖ 不在 vision-router 白名单（无孪生属正常：这一档走像素网格/转述兜底）`);
    continue;
  }
  if (!ok) missing += 1;
  console.log(`  ${twin.padEnd(28)} ${ok ? '✅ 存在（识图可自动打开）' : '❌ 不存在（白名单内有它却没有孪生 → 检查插件/autoWrapProviders）'}`);
}
const enabled = cfg.socialV2?.media?.visionWrapper?.enabled === true;
console.log(`\n桥接联动开关：${enabled ? '已开' : '已关'}（config.json > socialV2.media.visionWrapper.enabled）`);
if (missing) console.log(`⚠️ 有 ${missing} 个链上 provider 缺 twin：检查插件是否加载、autoWrapProviders 是否被关。`);
process.exit(missing ? 1 : 0);
