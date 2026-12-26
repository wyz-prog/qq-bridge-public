// 开闸前沙箱对照：证明「总闸 → 决策 → 执行 → 归位 → 审计 → 投影 → T9」整条机制通。
// 全程只在 os.tmpdir() 建夹具，零写生产 config.json / state/audit.jsonl。
//   node scripts/preview-audit-gate.mjs            # 人类可读
//   node scripts/preview-audit-gate.mjs --json     # 机器可读
// 退出码 0 = 机制通；非 0 = 有环节断了，禁止开闸。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { A2Runner, A2_DEFAULTS } from '../src/autonomous/autonomous-a2-exec-lib.js';
import { appendAudit, readAudit, verifyAudit, auditFilePath } from '../src/autonomous/autonomous-audit-lib.js';
import { runLayeredRegression } from '../src/autonomous/autonomous-regression-lib.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const asJson = argv.includes('--json');

const results = [];
function check(id, desc, ok, detail) {
  results.push({ id, desc, ok: !!ok, detail });
}
function tmp(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `gate-${tag}-`));
}
function mkCfg(root, enabled) {
  return {
    autonomous: {
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away' },
      whitelist: { roots: [path.join(root, 'playground')], apps: [] },
      egress: { send_message: false, upload: false, delete_file: false },
      enabled
    }
  };
}
function mkPresence(state) {
  return { state, idleMs: state === 'AWAY' ? 30 * 60000 : 0 };
}

// ── ① 默认值必须是关 ────────────────────────────────────────────────
check('G1', 'A2 默认总闸关闭', A2_DEFAULTS.enabled === false, { enabled: A2_DEFAULTS.enabled });

// ── ② 关闸对照：零决策、零审计 ─────────────────────────────────────
const offRoot = tmp('off');
const off = new A2Runner({ root: offRoot, cfg: mkCfg(offRoot, false) })
  .runOnce({ presence: mkPresence('AWAY'), at: Date.now() });
check('G2', '关闸：tick=false', off.decision.tick === false, { reason: off.decision.reason });
check('G3', '关闸：审计 0 行', off.audit.lines === 0 && off.events.length === 0, {
  lines: off.audit.lines, events: off.events
});

// ── ③ 开闸对照：决策 → 执行 → 归位 → 审计落行 ──────────────────────
const onRoot = tmp('on');
const on = new A2Runner({ root: onRoot, cfg: mkCfg(onRoot, true) })
  .runOnce({ presence: mkPresence('AWAY'), at: Date.now() });
const need = ['DECIDE', 'EXECUTE', 'HOMECOMING'];
check('G4', '开闸：tick=true', on.decision.tick === true, { reason: on.decision.reason });
check('G5', '开闸：审计真实落行', on.audit.lines >= 3, { lines: on.audit.lines, events: on.events });
check('G6', '开闸：DECIDE/EXECUTE/HOMECOMING 齐全', need.every((e) => on.events.includes(e)), {
  events: on.events
});
const onRows = readAudit(path.join(onRoot, 'state'));
check('G7', '审计 seq 从 0 连续', onRows.every((r, i) => r.seq === i), {
  seqs: onRows.map((r) => r.seq)
});

// ── ④ 哈希链 + HMAC 锚点：能验真，也能抓篡改 ────────────────────────
const keyRoot = tmp('hmac');
const key = 'gate-probe-key';
appendAudit(keyRoot, { module: 'gate', event: 'PROOF', detail: { n: 1 } }, { hmacKey: key });
check('G8', 'HMAC 正确 key 验链通过', verifyAudit(keyRoot, { hmacKey: key }).ok === true, {});
check('G9', 'HMAC 错误 key 验链失败', verifyAudit(keyRoot, { hmacKey: 'wrong' }).ok === false, {});
const kf = auditFilePath(keyRoot);
const tampered = JSON.parse(fs.readFileSync(kf, 'utf8').trim());
tampered.detail.n = 999;
fs.writeFileSync(kf, JSON.stringify(tampered) + '\n', 'utf8');
check('G10', '篡改 detail 被 HASH_篡改 抓到', verifyAudit(keyRoot, { hmacKey: key }).reason === 'HASH_篡改', {
  reason: verifyAudit(keyRoot, { hmacKey: key }).reason
});

// ── ⑤ 沙箱审计被投影消费，T9 四层在真实数据上跑绿 ────────────────────
const reg = runLayeredRegression({
  stateDir: path.join(onRoot, 'state'), root: ROOT, cfg: {},
  opts: { skipWriteView: false }
});
const auditLayer = reg.layers.find((l) => l.id === 'AUDIT');
const truthLayer = reg.layers.find((l) => l.id === 'TRUTH');
const b = auditLayer?.details?.before ?? {};
const a = auditLayer?.details?.after ?? {};
check('G11', 'T9 AUDIT 层显示真实 N→N（非 0→0）', b.lines > 0 && b.lines === a.lines, {
  before: b.lines, after: a.lines
});
check('G12', 'T9 四层在全沙箱数据上全绿', reg.ok === true, {
  summary: reg.summary, layers: reg.layers.map((l) => `${l.id}:${l.ok ? '绿' : '红'}`)
});
check('G13', 'TRUTH 层能溯源真实审计', truthLayer?.ok === true, {
  checked: truthLayer?.details, findings: (truthLayer?.findings || []).map((f) => f.code)
});

// ── ⑥ 在场不触发：避免"开了闸就乱动" ───────────────────────────────
const presentRoot = tmp('present');
const present = new A2Runner({ root: presentRoot, cfg: mkCfg(presentRoot, true) })
  .runOnce({ presence: mkPresence('PRESENT'), at: Date.now() });
check('G14', '在场态：tick=false、零审计', present.decision.tick === false && present.audit.lines === 0, {
  tick: present.decision.tick, lines: present.audit.lines, reason: present.decision.reason
});

const pass = results.filter((r) => r.ok).length;
const fail = results.length - pass;
const report = {
  at: new Date().toISOString(),
  ok: fail === 0,
  summary: `沙箱对照 ${pass}/${results.length} PASS / ${fail} FAIL ｜ ${fail === 0 ? '机制通，可开闸' : '机制有断点，禁止开闸'}`,
  results
};

if (asJson) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`沙箱对照 · ${report.at}`);
  for (const r of results) {
    console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${r.id} ${r.desc}`);
    if (Object.keys(r.detail || {}).length) console.log(`       ${JSON.stringify(r.detail)}`);
  }
  console.log(report.summary);
}
process.exitCode = report.ok ? 0 : 1;
