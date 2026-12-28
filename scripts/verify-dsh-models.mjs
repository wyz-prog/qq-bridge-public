// 验收脚本：确认 DSH 侧是否真的认识桥接链条里配置的 hfapi 新模型。
//
// 为什么需要：桥接只把 `provider/model` 名字传给 DSH 的 session/selectModel，
// 真正是否有这一档由 DSH 的 cordis 配置决定。链条写好了但 DSH 没重启，
// 表现就是「配置看着对，一唤醒就 ModelNotFound」，非常难查。
//
// 用法：node scripts/verify-dsh-models.mjs [期望模型1] [期望模型2] ...
// 退出码 0 = 全部认得；1 = 有缺失（缺哪些会打印出来）。

import { NodeApiClient } from '../src/dsh/dsh-client.js';
import fs from 'fs';
import path from 'path';

const CFG_PATH = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'config.json');

function loadCfg() {
  try {
    return JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
  } catch {
    return {};
  }
}
const cfg = loadCfg();
const BASE = process.env.DSH_BASE_URL || cfg.dsh?.baseUrl || 'http://127.0.0.1:3000';
// 默认验收 hfapi；验收 dsh-router 组合档用 EXPECT_PROVIDER=router
const EXPECT_PROVIDER = process.env.EXPECT_PROVIDER || 'hfapi';
const expect = process.argv.slice(2);
// 默认档随 DSH 侧实际在册档位走：hy4 / deepseek-v4-pro 已于 11-21 退役并从
// cordis.patch.yml 清掉，DSH hfapi 侧现只剩 glm-5.3-flash / qwen3.8-flash 两档保留
// （见 owner-todo「hfapi 退役档的窗口声明」条）。旧默认值会误报「缺 2 档」，重启 DSH 也救不回来。
// 要验退役档或自定义档，显式传参：node scripts/verify-dsh-models.mjs <model> ...
const wanted = expect.length ? expect : ['glm-5.3-flash', 'qwen3.8-flash'];

function unwrap(res, label) {
  if (res && res.ok === false) throw new Error(`${label}: ${res.error || 'failed'}`);
  return res;
}

// 鉴权口径与桥接完全一致（见 bridge.js 里 new NodeApiClient 那一处），
// 否则脚本自己拿不到 401 之外的任何信息，验收就成了假的。
const api = new NodeApiClient(BASE, undefined, {
  token: cfg.dsh?.authToken,
  tokenExplicit: cfg.dsh?.authTokenExplicit === true,
  header: cfg.dsh?.authHeader,
  prefix: cfg.dsh?.authPrefix,
  allowRemote: cfg.dsh?.allowRemote === true
});

let catalog;
// 2026-12-01：DSH 每次重启都会换端口，桥接把新端口回写 config.json 需要几秒。
// 回归如果恰好在这个窗口里跑，就会拿到「上一轮端口」→ fetch failed → 假红
// （20:07 那次 8 条红里，probe-vision-routes / verify-dsh-models / onebot 三条都是这个）。
// 所以连不上时重读一次 config.json，端口变了就按新端口重试一次；端口没变才判真挂。
async function loadCatalog() {
  // 2026-12-19（DSH 0.3）：session.modelCatalog / session.models 在 0.3 上都回 404，
  // 新路由是 models.catalog（返回体 {default, routableProviders, groups, failures}，
  // groups[].models[].id 与旧口径一致）。新→旧依次试，与 src/bridge-fetch-model-catalog.js 同口径。
  for (const route of ['models.catalog', 'session.modelCatalog', 'session.models']) {
    try {
      const v = unwrap(await api.callUnary(route, {}), route);
      if (v) return v;
    } catch { /* 试下一条 */ }
  }
  throw new Error('三条模型目录 RPC 全部失败（models.catalog / session.modelCatalog / session.models）');
}
try {
  catalog = await loadCatalog();
} catch (first) {
  const fresh = loadCfg();
  const freshBase = process.env.DSH_BASE_URL || fresh.dsh?.baseUrl || '';
  if (!freshBase || freshBase === BASE) {
    console.error(`❌ 连不上 DSH 模型目录（${BASE}）：${String(first?.message ?? first).slice(0, 160)}`);
    console.error('   端口没变，说明 DSH 真没起或在重启中；起好了再跑一次。');
    process.exit(1);
  }
  const api2 = new NodeApiClient(freshBase, undefined, {
    token: fresh.dsh?.authToken,
    tokenExplicit: fresh.dsh?.authTokenExplicit === true,
    header: fresh.dsh?.authHeader,
    prefix: fresh.dsh?.authPrefix,
    allowRemote: fresh.dsh?.allowRemote === true
  });
  try {
    catalog = unwrap(await api2.callUnary('session.modelCatalog', {}), 'session/modelCatalog');
    console.log(`↻ 端口换了（${BASE} → ${freshBase}），按 config.json 的新值重试成功`);
  } catch (second) {
    console.error(`❌ 连不上 DSH 模型目录（重试 ${freshBase} 仍失败）：${String(second?.message ?? second).slice(0, 160)}`);
    process.exit(1);
  }
}

const groups = catalog?.result?.value?.groups ?? catalog?.value?.groups ?? catalog?.groups ?? [];
const group = groups.find((g) => String(g?.id) === EXPECT_PROVIDER);
if (!group) {
  console.error(`❌ DSH 里没有 provider「${EXPECT_PROVIDER}」，现有：${groups.map((g) => g?.id).join(', ') || '(空)'}`);
  process.exit(1);
}

const ids = (group.models ?? []).map((m) => String(m?.id ?? ''));
console.log(`DSH · ${EXPECT_PROVIDER} 现有 ${ids.length} 档：`);
for (const id of ids) console.log(`  · ${id}`);

const missing = wanted.filter((w) => !ids.includes(w));
console.log('');
if (missing.length) {
  console.error(`❌ 缺失 ${missing.length} 档：${missing.join(', ')}`);
  console.error('   → DSH 侧未加载（改完 cordis.patch.yml 必须重启 DSH 才生效）');
  process.exit(1);
}
console.log(`✅ 全部认得：${wanted.join(', ')}`);
