#!/usr/bin/env node
// 模型雷达（2026-11-27）
//
// 每天对比各 provider 的 /v1/models 与免费额度情报站，找出「新增模型 / 下线模型 / 新活动」。
// 只做三件事：抓、存快照、和上一份快照比；不写项目配置、不改模型链、不外发任何东西。
// key 只在本进程里当请求头用，日志与快照里只出现模型 id，不出现 key。
//
// 用法：
//   node scripts/model-radar.mjs          跑一次并打印摘要
//   node scripts/model-radar.mjs --quiet  只落快照，不打印
//   node scripts/model-radar.mjs --json   打印 latest.json
//
// 输出：
//   state/model-radar/snapshot.json      各源当前完整清单（下次 diff 的基线）
//   state/model-radar/latest.json        今天的变化（日报读它）
//   ~/.workbuddy/kb/.state/model-radar.json  同上，给 kb-gate 日报用
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE_DIR = path.join(ROOT, 'state', 'model-radar');
const SNAPSHOT = path.join(STATE_DIR, 'snapshot.json');
const LATEST = path.join(STATE_DIR, 'latest.json');
const KB_STATE = path.join(os.homedir(), '.workbuddy', 'kb', '.state', 'model-radar.json');

const readJson = (p, fallback = null) => {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
};

// provider 端点表。链上新增 provider 时，这里补一行即可；找不到的会标「未覆盖」而不是静默漏掉。
const PROVIDERS = {
  modelscope: { keyEnv: 'MODELSCOPE_ACCESS_TOKEN', url: 'https://api-inference.modelscope.cn/v1/models' },
  bailian: { keyEnv: 'BAILIAN_API_KEY', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/models' },
  longcat: { keyEnv: 'LONGCAT_API_KEY', url: 'https://api.longcat.chat/openai/v1/models' },
  zhipu: { keyEnv: 'ZHIPU_API_KEY', url: 'https://open.bigmodel.cn/api/paas/v4/models' },
  siliconflow: { keyEnv: 'SILICONFLOW_API_KEY', url: 'https://api.siliconflow.cn/v1/models' },
  tokenhub: { keyEnv: 'TOKENHUB_API_KEY', url: 'https://tokenhub.tencentmaas.com/v1/models' },
  hfapi: { keyEnv: 'HFAPI_API_KEY', url: 'https://hfapi.cloud/v1/models' },
  deepai: { url: 'http://127.0.0.1:10087/v1/models' },
};

const credCache = new Map();
function readCredential(keyEnv) {
  if (!keyEnv) return '';
  if (credCache.has(keyEnv)) return credCache.get(keyEnv);
  let v = String(process.env[keyEnv] || '').trim();
  if (!v) {
    try {
      const txt = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8');
      const m = txt.match(new RegExp(`^\\s*${keyEnv}:\\s*(.+)$`, 'm'));
      if (m) v = m[1].trim().replace(/^['"]|['"]$/g, '');
    } catch { /* 凭据文件缺失就当没有 */ }
  }
  credCache.set(keyEnv, v);
  return v;
}

// 链上在用的 provider：链配置 + 探针产出的 provider 汇总，配置改了下一天自动跟上。
function discoverProviders() {
  const cfg = readJson(path.join(ROOT, 'config.json'), {}) || {};
  const monitor = readJson(path.join(ROOT, 'state', 'quota-monitor.json'), {}) || {};
  const names = new Set();
  const chains = [cfg?.dsh?.modelChain, cfg?.dsh?.privateChain, cfg?.dsh?.internalChain, cfg?.dsh?.housekeepingChain];
  if (cfg?.dsh?.modelChainByKey && typeof cfg.dsh.modelChainByKey === 'object') {
    for (const v of Object.values(cfg.dsh.modelChainByKey)) if (Array.isArray(v)) chains.push(v);
  }
  for (const chain of chains) {
    if (!Array.isArray(chain)) continue;
    for (const e of chain) if (e?.provider) names.add(String(e.provider));
  }
  for (const key of Object.keys(monitor?.results || monitor?.providers || {})) names.add(String(key));
  names.add('deepai');
  return [...names].sort();
}

function pickIds(body) {
  const arr = Array.isArray(body) ? body : (body?.data || body?.models || []);
  const out = [];
  for (const it of arr) {
    if (!it) continue;
    const id = typeof it === 'string' ? it : (it.id || it.model || it.name);
    if (id) out.push(String(id));
  }
  return [...new Set(out)].sort();
}

async function fetchModels(name, spec) {
  const headers = { accept: 'application/json' };
  const key = readCredential(spec.keyEnv);
  if (spec.keyEnv && key) headers.authorization = `Bearer ${key}`;
  const res = await fetch(spec.url, { headers, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return pickIds(await res.json());
}

// token-fbi 的渠道块 = 渠道名 + 模型行 + 描述（里含「无截止时间 / 至 11-30」）+「点击领取」。
// 只收「不花积分也能用」的免费体验：描述或模型行要含「免费」，纯签到攒积分的跳过。
const PROMO_VERSION = 2;
function promoKey(p) { return `${p.agent}｜${p.models}｜${p.date}`; }
function parsePromos(text) {
  const lines = String(text || '').split('\n').map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!/^点击领取/.test(lines[i])) continue;
    // 一个渠道块固定 5 行：类别 / 状态 / 渠道名 / 模型 / 描述（描述里带起止日期）
    const raw = lines.slice(Math.max(0, i - 6), i)
      .filter((s) => !/⭐|站长推荐|合作赞助|广告|赞助展示|立即选购|前往官网|点击领取/.test(s));
    if (raw.length < 3) continue;
    const desc = raw[raw.length - 1];
    const modelLine = raw[raw.length - 2];
    // 渠道名：跳过「限时活动/工具/大模型/长期免费」这类标签行和单独的分隔符行
    const cats = /^(限时活动|工具|大模型|长期免费|免费层|限免)$/;
    const agent = raw.find((s) => !cats.test(s) && !/^[·・]/.test(s) && s.length <= 40) || raw[0];
    if (!/免费|限免|0\s*积分/.test(desc) && !/免费|限免/.test(modelLine)) continue;
    const shortModels = modelLine.split(/[·・]/).map((s) => s.trim()).filter(Boolean).slice(0, 3).join(' · ');
    let date = '限时';
    const range = desc.match(/(\d{1,2}\/\d{1,2})\s*(?:\d{1,2}:\d{2})?\s*[–~—-]\s*(\d{1,2}\/\d{1,2})/);
    if (range) date = `${range[1]}–${range[2]}`;
    else if (/无截止时间|永久免费|长期免费|每月/.test(desc)) date = '长期';
    else {
      const m = desc.match(/至\s*(\d{1,2}[-/]\d{1,2})/);
      if (m) date = '至 ' + m[1];
      else if (/截止时?间?未公布|未公布截止|额满即止/.test(desc)) date = '截止未公布';
    }
    out.push({ agent: agent.slice(0, 30), models: shortModels.slice(0, 60), date });
  }
  const seen = new Set();
  return out.filter((p) => { const k = promoKey(p); if (seen.has(k)) return false; seen.add(k); return true; });
}

async function fetchTokenFbi() {
  const res = await fetch('https://token-fbi.com/', { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  const text = html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, '\n')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
  return parsePromos(text);
}

function diffList(prev = [], curr = []) {
  const p = new Set(prev);
  const c = new Set(curr);
  return {
    added: curr.filter((x) => !p.has(x)),
    removed: prev.filter((x) => !c.has(x)),
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const quiet = argv.includes('--quiet');
  const asJson = argv.includes('--json');

  const prev = readJson(SNAPSHOT, {}) || {};
  const prevModels = prev.models || {};
  const prevPromos = prev.promos || [];
  const firstRun = !prev.updatedAt;

  const models = {};
  const errors = {};
  const uncovered = [];
  for (const name of discoverProviders()) {
    const spec = PROVIDERS[name];
    if (!spec) { uncovered.push(name); continue; }
    try {
      models[name] = await fetchModels(name, spec);
    } catch (e) {
      errors[name] = String(e?.message || e).slice(0, 120);
    }
  }

  let promos = [];
  let promoError = '';
  try {
    promos = await fetchTokenFbi();
  } catch (e) {
    promoError = String(e?.message || e).slice(0, 120);
  }
  // 抓失败时沿用上一份键，别把「抓不到」误判成「活动全下线」
  const promoKeys = promoError ? prevPromos : promos.map(promoKey);

  const result = {
    date: new Date().toISOString().slice(0, 10),
    generatedAt: new Date().toISOString(),
    firstRun,
    models: {},
    promos: { added: [], removed: [] },
    uncovered,
    errors,
    promoError,
  };
  for (const [name, list] of Object.entries(models)) {
    const d = diffList(prevModels[name] || [], list);
    // 首次运行、或该源上次还没接入时，只建基线，不把全量当「新增」刷屏
    if (!firstRun && prevModels[name] && (d.added.length || d.removed.length)) result.models[name] = d;
  }
  // 情报站条目格式升到 v2（对象 + 日期），老快照只当基线，不把全量当新增
  if (!firstRun && !promoError && prev.version === PROMO_VERSION) {
    const d = diffList(prevPromos, promoKeys);
    result.promos = {
      added: d.added.map((k) => promos.find((p) => promoKey(p) === k)).filter(Boolean),
      removed: d.removed,
    };
  }

  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(SNAPSHOT, JSON.stringify({
    version: PROMO_VERSION,
    updatedAt: result.generatedAt,
    models,
    promos: promoKeys,
  }, null, 2));
  fs.writeFileSync(LATEST, JSON.stringify(result, null, 2));
  try {
    fs.mkdirSync(path.dirname(KB_STATE), { recursive: true });
    fs.writeFileSync(KB_STATE, JSON.stringify(result, null, 2));
  } catch { /* 知识库状态目录不可写不影响本地结果 */ }

  if (asJson) { console.log(JSON.stringify(result, null, 2)); return; }
  if (quiet) return;

  const lines = [];
  for (const [name, d] of Object.entries(result.models)) {
    const parts = [];
    if (d.added.length) parts.push(`+${d.added.length}（${d.added.slice(0, 3).join(', ')}${d.added.length > 3 ? '…' : ''}）`);
    if (d.removed.length) parts.push(`-${d.removed.length}（${d.removed.slice(0, 3).join(', ')}${d.removed.length > 3 ? '…' : ''}）`);
    lines.push(`${name} ${parts.join(' ')}`);
  }
  if (result.promos.added.length) {
    const txt = result.promos.added.slice(0, 3).map((p) => `${p.agent} ${p.models}（${p.date}）`).join(' / ');
    lines.push(`免费体验 +${result.promos.added.length}：${txt}`);
  }
  if (result.promos.removed.length) lines.push(`免费活动 -${result.promos.removed.length}`);
  if (firstRun) lines.push('首次运行，已建基线（不报新增）');
  if (uncovered.length) lines.push(`未覆盖：${uncovered.join(', ')}`);
  if (Object.keys(errors).length) lines.push(`抓取失败：${Object.entries(errors).map(([k, v]) => `${k}(${v})`).join(', ')}`);
  if (promoError) lines.push(`情报站失败：${promoError}`);
  console.log(lines.length ? `模型雷达 ${result.date}\n${lines.map((l) => '· ' + l).join('\n')}` : `模型雷达 ${result.date}\n· 无变化`);
}

main().catch((e) => {
  console.error(`模型雷达失败：${e?.message || e}`);
  process.exitCode = 1;
});
