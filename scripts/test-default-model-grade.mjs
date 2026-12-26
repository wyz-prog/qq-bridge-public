#!/usr/bin/env node
/**
 * test-default-model-grade.mjs —— G6「默认模型体检」分级契约（2026-11-12）
 *
 * 背景：这条闸原来把所有问题一锅端判红。可它守的两类东西性质完全不同：
 *
 *   · provider 不在册 / 模型不存在 —— 配置写错了，DSH 一定 401 或找不到模型。
 *     这是真回归，必须红，红了要立刻有人修。
 *   · 窗口 < 200K / 付费档 —— 由 DSH 本体按**界面选择回写**到 cordis.patch.yml，
 *     配置层改无效（知识库 20261111-model-allocation-by-purpose 记过）。实测
 *     11-12 凌晨在 131K / 200K 之间横跳三次，同一份代码红一次绿一次。
 *
 * 永远红的那条会把真回归淹掉 —— 175 项里 1 红，分不清是配置坏了还是它又跳了。
 * 所以分级：硬项 FAIL、软项 WARN，但软项必须**可见**（打印 + doctor 第 10 项）。
 *
 * 本测试守的就是这条分界线，防止以后有人顺手把 warnings 塞回 problems：
 *   ① 131K 免费档      → exit 0，problems 空，warnings 1 条
 *   ② *-vision 别名    → exit 1，problems 非空
 *   ③ 模型不在 provider → exit 1，problems 非空
 *   ④ --strict + 131K  → exit 1（保留硬拦能力）
 *   ⑤ 付费档           → exit 0，warnings 含「付费」
 *
 * 反例 patch 由**真实 cordis.patch.yml** 改造生成，不手写假 YAML ——
 * 这样上游 schema 变了、字段改名了，会在这里先炸，而不是在线上静默放过。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// 2026-11-24：patch 里有 DSH 写的 `!!js` 行，原生 js-yaml 会抛 unknown tag。
// 读写都必须走带 schema 的版本，否则 dump 回去的 `{__jsExpr}` 变成普通 mapping（静默改语义）。
import { loadCordisYaml, dumpCordisYaml } from './lib/cordis-yaml.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'verify-dsh-default-model.mjs');
const REAL_PATCH = process.env.DSH_PATCH
  || path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');

if (!fs.existsSync(REAL_PATCH)) {
  console.error(`找不到真实 patch：${REAL_PATCH}（本测试以它为基底造反例）`);
  process.exit(1);
}

const flat = loadCordisYaml(fs.readFileSync(REAL_PATCH, 'utf8'));
const defBlock = flat.find((x) => x && x.id === 'agent-default-model');
const llmBlock = flat.find((x) => x && x.id === 'llm-pi-ai');
if (!defBlock || !llmBlock) {
  console.error('真实 patch 里找不到 agent-default-model / llm-pi-ai，schema 可能变了');
  process.exit(1);
}
// 从真实 providers 里挑一个 200K 免费档做「好值」锚点，挑不到就直接失败
const provs = llmBlock.config?.providers || {};
const pickGood = () => {
  for (const [p, v] of Object.entries(provs)) {
    for (const m of (Array.isArray(v?.models) ? v.models : [])) {
      if (Number(m?.contextWindow) >= 200_000 && !/收费|付费|¥|paid/i.test(String(m?.name || ''))) {
        return { provider: p, model: String(m.id) };
      }
    }
  }
  return null;
};
const pickSmall = () => {
  // 优先挑「小窗 + 免费」，否则付费档会同时触发付费软项，把「只有窗口一条」的断言搞脏
  let fallback = null;
  for (const [p, v] of Object.entries(provs)) {
    for (const m of (Array.isArray(v?.models) ? v.models : [])) {
      const win = Number(m?.contextWindow) || 0;
      if (!(win > 0 && win < 200_000)) continue;
      const cand = { provider: p, model: String(m.id) };
      if (!/收费|付费|¥|paid/i.test(String(m?.name || ''))) return cand;
      if (!fallback) fallback = cand;
    }
  }
  return fallback;
};
const pickPaid = () => {
  for (const [p, v] of Object.entries(provs)) {
    for (const m of (Array.isArray(v?.models) ? v.models : [])) {
      if (Number(m?.contextWindow) >= 200_000 && /收费|付费|¥|paid/i.test(String(m?.name || ''))) {
        return { provider: p, model: String(m.id) };
      }
    }
  }
  return null;
};

const GOOD = pickGood();
const SMALL = pickSmall();
const PAID = pickPaid();

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'g6-grade-'));
const mk = (name, mutate) => {
  const copy = JSON.parse(JSON.stringify(flat));
  mutate(copy);
  const p = path.join(tmp, name);
  fs.writeFileSync(p, dumpCordisYaml(copy));
  return p;
};
const setDefault = (copy, provider, model) => {
  const d = copy.find((x) => x && x.id === 'agent-default-model');
  d.config.provider = provider;
  d.config.model = model;
};

const runVerify = (patch, extra = []) => {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, '--patch', patch, '--json', ...extra], {
      encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe']
    });
    return { code: 0, json: JSON.parse(out) };
  } catch (e) {
    let json = null;
    try { json = JSON.parse(e.stdout || ''); } catch { /* 忽略 */ }
    return { code: e.status ?? 1, json };
  }
};

let pass = 0; let fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`); }
};

if (!SMALL) {
  console.log('SKIP 找不到 <200K 的档做反例；当前 providers 全是 200K+，分级分不出来');
} else {
  const pSmall = mk('small.yml', (c) => setDefault(c, SMALL.provider, SMALL.model));
  const r1 = runVerify(pSmall);
  check('① 131K 免费档：exit 0（不判红）', r1.code === 0, `exit=${r1.code}`);
  check('① 131K 免费档：problems 为空', (r1.json?.problems || []).length === 0, JSON.stringify(r1.json?.problems));
  const ws1 = r1.json?.warnings || [];
  check('① 131K 免费档：warnings 含窗口那条', ws1.some((w) => /窗口/.test(w)), JSON.stringify(ws1));
  check('① 131K 免费档：不误报付费（挑的是免费档）', !ws1.some((w) => /付费/.test(w)), JSON.stringify(ws1));
  check('① 131K 免费档：只有窗口 1 条软提示', ws1.length === 1, JSON.stringify(ws1));
  check('① 131K 免费档：ok=true 但窗口事实仍如实上报', r1.json?.ok === true && Number(r1.json?.contextWindow) === Number(provs[SMALL.provider].models.find((m) => String(m.id) === SMALL.model).contextWindow),
    `ok=${r1.json?.ok} win=${r1.json?.contextWindow}`);

  const r4 = runVerify(pSmall, ['--strict']);
  check('④ --strict + 131K：exit 1（硬拦能力保留）', r4.code === 1, `exit=${r4.code}`);
}

if (GOOD) {
  const pGood = mk('good.yml', (c) => setDefault(c, GOOD.provider, GOOD.model));
  const r = runVerify(pGood);
  check('⑥ 200K 免费档：exit 0 且 problems/warnings 全空', r.code === 0 && !(r.json?.problems || []).length && !(r.json?.warnings || []).length,
    JSON.stringify({ code: r.code, p: r.json?.problems, w: r.json?.warnings }));
}

// ② provider 不在册（旧事故值 zhipu-vision/glm-4.5-flash 的形状）
// 2026-11-15 判据更新后要分两种「*-vision」：
//   ②a **真没被注册的孪生**（基名不在 vision-router.wrappedProviders 里）→ 必须硬拦 exit 1。
//       这是「provider 压根不存在」，家会话会天天 401/找不到模型。
//   ②b **真被注册的孪生**（基名在 wrappedProviders 里，vision-router 会真的注册它）
//       → 「provider 未定义」不该判红，但它**基名的窗口照样要查**：
//         zhipu-vision/glm-4.5-flash 的基名窗口只有 131K，装不下记忆 → 软警告必须报出来。
//       若把②b也判红，doctor 会天天报「家会话默认模型坏档」，红项把真回归淹掉；
//       若把②b判绿又不报窗口，就是把「窗口装不下」这条护栏一起免掉了。
const visionWrapped = (() => {
  const vb = flat.find((x) => x && x.id === 'vision-router');
  return (vb?.config?.wrappedProviders || []).map((e) => String(e?.provider || ''));
})();
// ②a 的样本要挑一个**真没被注册**的孪生：基名不在 wrappedProviders 里。
// （zhipu 现在在名单里，所以 zhipu-vision 是「已注册孪生」，属 ②b 的范畴）
const unregisteredTwinBase = Object.keys(provs).find(
  (p) => !visionWrapped.includes(p) && !p.endsWith('-vision')
    && (provs[p].models || []).some((m) => String(m?.id))
);
if (unregisteredTwinBase) {
  const someModel = String((provs[unregisteredTwinBase].models || [])[0].id);
  const pAlias = mk('alias.yml', (c) => setDefault(c, `${unregisteredTwinBase}-vision`, someModel));
  const r2 = runVerify(pAlias);
  check('②a *-vision 别名（未注册）：exit 1（必须硬拦）', r2.code === 1, `exit=${r2.code} provider=${unregisteredTwinBase}-vision`);
  check('②a *-vision 别名（未注册）：problems 说明是别名而非打错', /别名/.test((r2.json?.problems || []).join(' ')),
    JSON.stringify(r2.json?.problems));
} else {
  console.log('SKIP 找不到「未注册的 *-vision 孪生」样本，②a 未验证');
}

// ②b 已注册的孪生档：查基名是否真在 vision-router 的 wrappedProviders 里
const registeredTwin = (() => {
  // 找一对：基名在静态 providers 里、且在 wrappedProviders 里、且有 <200K 的档
  for (const p of visionWrapped) {
    const pb = provs[p];
    if (!pb) continue;
    for (const m of pb.models || []) {
      if (Number(m?.contextWindow) > 0 && Number(m.contextWindow) < 200000) {
        return { provider: p, model: String(m.id), window: Number(m.contextWindow) };
      }
    }
  }
  return null;
})();
if (registeredTwin) {
  const pTwin = mk('twin.yml', (c) => setDefault(c, `${registeredTwin.provider}-vision`, registeredTwin.model));
  const r2b = runVerify(pTwin);
  check('②b 已注册孪生档：exit 0（provider 未定义不判红）', r2b.code === 0,
    `exit=${r2b.code} ${JSON.stringify(r2b.json?.problems)}`);
  check('②b 已注册孪生档：problems 为空', !(r2b.json?.problems || []).length,
    JSON.stringify(r2b.json?.problems));
  const ws2b = r2b.json?.warnings || [];
  check('②b 已注册孪生档：窗口按基名回查并报软警告（护栏没被免掉）',
    ws2b.some((w) => /窗口/.test(w)), JSON.stringify(ws2b));
} else {
  console.log('SKIP 找不到「已注册孪生档的基名 + <200K 档」组合，②b 未验证');
}

// ③ provider 在册但模型不在（打错名字）
const pWrongModel = mk('wrong-model.yml', (c) => setDefault(c, GOOD?.provider || Object.keys(provs)[0], 'no-such-model-xyz'));
const r3 = runVerify(pWrongModel);
check('③ 模型不在 provider 列表里：exit 1', r3.code === 1, `exit=${r3.code}`);
check('③ 模型不在 provider 列表里：problems 提示不在 models 列表', /不在.*models/.test((r3.json?.problems || []).join(' ')),
  JSON.stringify(r3.json?.problems));

// ⑤ 付费档
if (PAID) {
  const pPaid = mk('paid.yml', (c) => setDefault(c, PAID.provider, PAID.model));
  const r5 = runVerify(pPaid);
  check('⑤ 付费档：exit 0（软项）', r5.code === 0, `exit=${r5.code}`);
  check('⑤ 付费档：warnings 含「付费」', /付费/.test((r5.json?.warnings || []).join(' ')), JSON.stringify(r5.json?.warnings));
} else {
  console.log('SKIP 找不到「名字含收费」的 200K 档，付费软项未验证');
}

// ⑦ 软项不得静默：doctor 必须把默认模型单列一项
const doctorSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'doctor.mjs'), 'utf8');
check('⑦ doctor 有独立的默认模型项（软项可见，不是静默降级）', /\[\d+\]\s*默认模型/.test(doctorSrc.replace(/\\n/g, '')),
  'doctor.mjs 里找不到「[N] 默认模型」段');
check('⑦ doctor 把软项以 ⚠️ 打印', /j\.warnings/.test(doctorSrc) && /⚠️/.test(doctorSrc));
// brief 是桥启动唯一落 state/doctor.log 的文本。实测过：软项在时不改措辞，
// 它会输出「…默认模型 均正常」而实际窗口不够 —— 事后回滚查日志会被误导。
check('⑦ doctor --brief 在软项下不说「默认模型 均正常」', /const normalList = soft/.test(doctorSrc)
  && /softMark/.test(doctorSrc) && /DSH 回写项，不阻断/.test(doctorSrc),
  'brief 分支没有把软项从「均正常」名单里摘掉');

// ⑧ regression 的 G6 不再把 warnings 当 FAIL
const regSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'regression-check.mjs'), 'utf8');
const g6 = regSrc.slice(regSrc.indexOf('G6 · DSH 默认模型'), regSrc.indexOf('G7 · 兜底转发'));
check('⑧ regression G6 用 problems 判红，warnings 走 WARN', /j\.problems\.length/.test(g6) && /rec\('WARN',\s*'G6/.test(g6),
  'G6 分支里没看到 problems→FAIL / warnings→WARN 的分流');

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 忽略 */ }

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
