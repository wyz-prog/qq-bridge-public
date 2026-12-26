#!/usr/bin/env node
/**
 * test-fixed-compaction-threshold.mjs —— 固定压缩触发点回归（含负向对照）
 *
 * 验证 2026-11-11 老大要求的「设个固定压缩值，按 128K 上限」：
 *   ① 单一来源存在（config.json > dsh.modelChainPolicy.fixedCompactionTokens）
 *   ② 所有 ≥128K 档的**有效触发点**统一到固定值（min(窗口×ratio, 窗口−预留−headroom)）
 *      —— 2026-11-14 老大改口径「私聊走231k」后拆成两组：
 *         非私聊档 → fixedCompactionTokens(96K)，私聊档 → privateFixedCompactionTokens(≈231K)，
 *         组内仍要求「真·固定」，组间本来就该是两档值，不许拿它报「固定值未生效」。
 *   ③ 小窗口档不越界；retention 不吃掉触发点；摘要仍是免费档
 *   ④ 体检脚本本身全绿
 *   ⑤ 负向对照两条：全档一刀切旧值必须红；只把私聊档打回旧值也必须红
 *      （后者证明分组断言真在管私聊档，而不是因为漏扫才「绿」）
 *
 * 用法：node scripts/test-fixed-compaction-threshold.mjs
 * 退出码：0 = 全绿；1 = 有 FAIL
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
// 2026-11-24：patch 含 DSH 写的 `!!js` 行；读 + 回写都要带 schema，见 scripts/lib/cordis-yaml.mjs。
import { loadCordisYaml, dumpCordisYaml } from './lib/cordis-yaml.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const VERIFY = path.join(__dirname, 'verify-compaction-policy.mjs');
const PATCH = path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml');
const FIXED_WINDOW = 131072;
const TOLERANCE = 2048;

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
};

function verify(patchPath) {
  const r = spawnSync(process.execPath, [VERIFY, '--json', '--patch', patchPath], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
  let data = null;
  try { data = JSON.parse(r.stdout); } catch { /* 交给断言报红 */ }
  return { status: r.status, data, stderr: r.stderr };
}

console.log('固定压缩触发点回归：');

// ① 单一来源
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const fixed = Number(cfg.dsh?.modelChainPolicy?.fixedCompactionTokens || 0);
// 2026-11-14 老大拍板「私聊走231k」：私聊链档位单独一个目标值，
// 128K 上限那条推导只对非私聊档成立（私聊跑 router/loomy-glm，1M 窗口免费档）。
const privFixed = Number(cfg.dsh?.modelChainPolicy?.privateFixedCompactionTokens || 0);
const privTiers = new Set(cfg.dsh?.modelChainPolicy?.privateFixedCompactionTiers || []);
check('config.json 有固定值单一来源', fixed > 0, `fixedCompactionTokens=${fixed}`);
check('固定值按 128K 上限留足余量（≤104K）', fixed > 0 && fixed <= FIXED_WINDOW - 8192 - 16384, `${fixed}`);
check('私聊固定值已声明且比非私聊档更宽（>固定值）', privFixed > fixed, `private=${privFixed} vs ${fixed}`);
// 2026-12-16：口径从「名单必须 ≥3 档」改为「要么有名单、要么有归位说明」。
// 12-15 分组归位：router 三档其实是群聊档（走 fixedCompactionExceptionTiers=140130），
// 私聊唯一档 gwchat/private 走豁免 200000 —— 名单被有意清空，notes 里写明了原因。
// 再硬要求非空就是在逼人把群聊档塞回私聊组按 231K 校验。
const privNotes = String(cfg.dsh?.modelChainPolicy?.privateFixedCompactionNotes || '');
if (privTiers.size === 0) {
  check('私聊固定值名单为空时必须有归位说明（privateFixedCompactionNotes 交代去向）',
    /归位|清空|豁免/.test(privNotes), privNotes.slice(0, 80));
} else {
  check('私聊固定值名单档位名带 provider/', [...privTiers].every((t) => /^[^/]+\/.+/.test(t)),
    [...privTiers].join(', '));
}

// ②~④ 当前配置
const cur = verify(PATCH);
check('体检脚本能以 --json 输出结构化结果', !!cur.data, (cur.stderr || '').slice(0, 160));
check('当前 patch 体检全绿（退出码 0）', cur.status === 0 && cur.data?.problems?.length === 0,
  `status=${cur.status} problems=${cur.data?.problems?.length}`);

// 插件加载期硬约束：compaction-basic 的 validateKeys 是严格白名单，多一个键就加载失败。
// 白名单来源：dsh-world/lib/compaction.js 的 schema（顶层 config 与 modelPolicies 条目各一份）。
// 2026-11-19 更正：旧注释写的是已不存在的 @deepseek-ai/dsh-compaction-basic，
//   而 defaultContextWindow 从没在这份抄来的白名单里 —— 于是 11-19 给每档补窗口声明时，
//   这道「不许有未知键」的守卫先红了（它没错，是白名单过期了）。补进白名单 = 与真实 schema 对齐，
//   守卫本身继续有效（拼错的键照样会被拦）。
const parsed = loadCordisYaml(fs.readFileSync(PATCH, 'utf8'));
const cb = (Array.isArray(parsed) ? parsed : []).find((b) => b && b.id === 'compaction-basic');
const POLICY_KEYS = ['thresholdRatio', 'headroomTokens', 'retainRatio', 'retainTokens',
  'summarizationProvider', 'summarizationModel', 'maxTokens', 'compactionRetries', 'maxOverflowRetries',
  // 2026-12-15：cordis.patch.yml 的 compaction-basic 新增 summarizationFallbacks（摘要档兜底链），
  // 属插件 3.x 合法键。白名单过期 → 这道守卫假红。补进来与真实 schema 对齐，守卫本身继续有效。
  'summarizationFallbacks',
  'defaultContextWindow'];
const TOP_KEYS = new Set([...POLICY_KEYS, 'modelPolicies', 'auto']);
const MODEL_KEYS = new Set([...POLICY_KEYS, 'provider', 'model']);
const topUnknown = Object.keys(cb?.config || {}).filter((k) => !TOP_KEYS.has(k));
const policyUnknown = (cb?.config?.modelPolicies || []).flatMap((p) => Object.keys(p).filter((k) => !MODEL_KEYS.has(k)));
check('顶层配置键全在插件白名单内（不会加载期抛 unknown key）', topUnknown.length === 0, topUnknown.join(', '));
check('每条 policy 键全在白名单内', policyUnknown.length === 0, [...new Set(policyUnknown)].join(', '));

const rows = cur.data?.rows || [];
// 2026-11-16：按档豁免（fixedCompactionExceptionTiers）不参与「固定值」离散度校验 ——
// 与 verify-compaction-policy.mjs 同一口径。原用例只按私聊名单分组，把
// wps-lingxi/deepseek-v4.1-flash（豁免 230686）算进非私聊组，于是范围变成
// 98300~230581、离散度 132281，报的是假红。豁免不等于免检：下面单独验它落在自己的豁免值上。
const exemptMap = cfg.dsh?.modelChainPolicy?.fixedCompactionExceptionTiers || {};
const exemptTiers = new Set(Object.keys(exemptMap));
const big = rows.filter((r) => r.win >= FIXED_WINDOW);
const exempt = big.filter((r) => exemptTiers.has(r.tier));
const nonPriv = big.filter((r) => !privTiers.has(r.tier) && !exemptTiers.has(r.tier));
const priv = big.filter((r) => privTiers.has(r.tier) && !exemptTiers.has(r.tier));
check('存在 ≥128K 的档位', big.length > 0, `${big.length} 个`);
check('私聊固定名单与按档豁免表不交叉（一档只能有一个目标值）',
  [...privTiers].every((t) => !exemptTiers.has(t)), [...privTiers].filter((t) => exemptTiers.has(t)).join(', '));
check('非私聊 ≥128K 档有效触发点落在 [固定值−2K, 固定值]',
  nonPriv.length > 0 && nonPriv.every((r) => r.effective <= fixed && r.effective >= fixed - TOLERANCE),
  `范围 ${Math.min(...nonPriv.map((r) => r.effective))}~${Math.max(...nonPriv.map((r) => r.effective))}`);
check('私聊档全部在名单内且一个不漏（改了名要同步名单）',
  priv.length === privTiers.size, `命中 ${priv.length}/${privTiers.size}`);
check('私聊档有效触发点落在 [私聊固定值−2K, 私聊固定值]',
  priv.every((r) => r.effective <= privFixed && r.effective >= privFixed - TOLERANCE),
  `范围 ${Math.min(...priv.map((r) => r.effective))}~${Math.max(...priv.map((r) => r.effective))}`);
// 豁免档换目标值校验：每个在册豁免档都必须在 patch 里出现，且触发点落在自己声明的值上。
check('每个豁免档都在 patch 里出现（豁免不能写空气）',
  Object.keys(exemptMap).every((t) => rows.some((r) => r.tier === t)),
  Object.keys(exemptMap).filter((t) => !rows.some((r) => r.tier === t)).join(', '));
check('豁免档触发点落在自己的豁免值上（±2K）',
  exempt.length > 0 && exempt.every((r) => {
    const want = Number(exemptMap[r.tier]);
    return Number.isFinite(want) && r.effective <= want && r.effective >= want - TOLERANCE;
  }),
  exempt.map((r) => `${r.tier}=${r.effective}/${exemptMap[r.tier]}`).join(' | '));
const spreadOf = (rs) => (rs.length ? Math.max(...rs.map((r) => r.effective)) - Math.min(...rs.map((r) => r.effective)) : Infinity);
check('非私聊 ≥128K 档触发点离散度 ≤ 2K（真·固定）', spreadOf(nonPriv) <= TOLERANCE, `${spreadOf(nonPriv)} tokens`);
check('私聊档触发点离散度 ≤ 2K（组内同样要真·固定）', priv.length === 0 || spreadOf(priv) <= TOLERANCE,
  priv.length === 0 ? '私聊组为空（全部走豁免档，见 privateFixedCompactionNotes）' : `${spreadOf(priv)} tokens`);
check('小窗口档触发点不超过固定值', rows.filter((r) => r.win > 0 && r.win < FIXED_WINDOW)
  .every((r) => r.effective <= fixed));
check('retention 不吃掉触发点', rows.filter((r) => r.win > 0)
  .every((r) => !r.retainTokens || r.retainTokens < r.effective));
check('摘要仍是免费档（群聊禁付费）', rows.length > 0 && rows.every((r) => !String(r.sumKey).startsWith('bailian/')),
  [...new Set(rows.map((r) => r.sumKey))].join(', '));

// ⑤ 负向对照：把所有 thresholdRatio 改成一刀切旧值 0.08，体检必须报红
const raw = fs.readFileSync(PATCH, 'utf8');
const broken = raw.replace(/(thresholdRatio:\s*)[0-9.]+/g, '$10.08');
const tmp = path.join(os.tmpdir(), `verify-fixed-compaction-negative-${process.pid}.yml`);
let neg = null;
try {
  fs.writeFileSync(tmp, broken, 'utf8');
  neg = verify(tmp);
  check('负向对照：体检报红（退出码 ≠ 0）', neg.status !== 0 && (neg.data?.problems?.length || 0) > 0,
    `status=${neg.status} problems=${neg.data?.problems?.length}`);
  const msgs = JSON.stringify(neg.data?.problems || []);
  check('负向对照：报的是「固定值未生效 / 离散度」而非无关错误',
    /固定值|离散度|低于固定值|超过固定值/.test(msgs), msgs.slice(0, 200));
} catch (e) {
  check('负向对照可构造', false, e.message);
} finally {
  try { fs.unlinkSync(tmp); } catch { /* noop */ }
}

// ⑤-b 负向对照·分组断言：只把私聊三档里的**一档**打回旧值 0.0937（≈96K）
// 为什么只改一档、不是三档全改：三档全改会让私聊组内离散度仍然为 0，
// 只能验出「低于私聊固定值」；只改一档则同时验出「私聊档组内离散度」两条，
// 两条都红才能证明分组断言真的在管私聊档，而不是因为漏扫才「绿」。
const tmp2 = path.join(os.tmpdir(), `verify-private-tier-negative-${process.pid}.yml`);
// 2026-12-16：私聊组已在 12-15 归位清空（全走豁免档），没有「私聊首档」可改。
// 对照要打的那一档不存在时，明确 skip 并说明原因，而不是留一条永远红的无效对照。
if (privTiers.size === 0) {
  check('负向对照②：跳过（私聊组已归位为空，见 privateFixedCompactionNotes）', true);
} else try {
  const firstPriv = [...privTiers][0];
  const doc = loadCordisYaml(raw);
  const cbx = (Array.isArray(doc) ? doc : []).find((b) => b && b.id === 'compaction-basic');
  const hit = (cbx?.config?.modelPolicies || []).find((p) => `${p.provider}/${p.model}` === firstPriv);
  check('负向对照②：能在 patch 里定位到私聊首档（定位不到则对照无效）', !!hit, firstPriv);
  if (hit) {
    hit.thresholdRatio = 0.0937;
    fs.writeFileSync(tmp2, dumpCordisYaml(doc), 'utf8');
    const neg2 = verify(tmp2);
    check('负向对照②：单档打回旧值后体检报红', neg2.status !== 0 && (neg2.data?.problems?.length || 0) > 0,
      `status=${neg2.status} problems=${neg2.data?.problems?.length}`);
    const m2 = JSON.stringify(neg2.data?.problems || []);
    check('负向对照②：报的是「私聊固定值 / 私聊档离散度」而非泛化错误',
      /低于私聊固定值|私聊档/.test(m2), m2.slice(0, 220));
  }
} catch (e) {
  check('负向对照②可构造', false, e.message);
} finally {
  try { fs.unlinkSync(tmp2); } catch { /* noop */ }
}

console.log(`\n结论：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
