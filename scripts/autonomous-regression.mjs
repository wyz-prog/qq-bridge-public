// T9 分层回归 CLI：一层一层证明「体验层改动没碰审计」。
//   node scripts/autonomous-regression.mjs            # 人类可读报告
//   node scripts/autonomous-regression.mjs --json     # 机器可读
//   node scripts/autonomous-regression.mjs --write    # 写 state/regression.json（供控制台读）
//   node scripts/autonomous-regression.mjs --full     # 附全套 test-*.mjs
// 全程只读审计；行为探针只刷新体验层投影 view/；不写 audit.jsonl、不碰总闸。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runLayeredRegression, resolveRegressionConfig } from '../src/autonomous/autonomous-regression-lib.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const write = argv.includes('--write');
const full = argv.includes('--full');

let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')); } catch { cfg = {}; }
const r = runLayeredRegression({ stateDir: path.join(ROOT, 'state'), root: ROOT, cfg });

let fullResult = null;
if (full) {
  const files = fs.readdirSync(path.join(ROOT, 'scripts'))
    .filter((f) => /^test-.*\.mjs$/.test(f)).sort();
  let pass = 0;
  const fail = [];
  for (const f of files) {
    try {
      // 单文件 180s 在 349 个判据串行 + 杀软实时扫描时会被偶发顶穿（2026-12-06 实测 media 被判 ETIMEDOUT，
      // 单独跑 40s 就绿）。放宽到 300s 仍能抓住真挂死，只是不再把「机器忙」当产品红。
      execFileSync(process.execPath, [path.join(ROOT, 'scripts', f)], {
        cwd: ROOT, encoding: 'utf8', stdio: 'pipe', timeout: 300_000
      });
      pass++;
    } catch (e) {
      fail.push({ file: f, status: e?.status ?? null, message: String(e?.message ?? '').slice(0, 160) });
    }
  }
  fullResult = { files: files.length, pass, fail };
}

const report = {
  ok: r.ok && (!fullResult || fullResult.fail.length === 0),
  at: r.at,
  config: resolveRegressionConfig(cfg),
  layers: r.layers,
  summary: r.summary,
  full: fullResult
};

if (write) {
  const p = path.join(ROOT, 'state', 'regression.json');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(report, null, 2), 'utf8');
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`T9 分层回归 · ${r.at}`);
  for (const l of r.layers) {
    const marks = l.findings.length ? ` · ${l.findings.map((f) => f.code).join(',')}` : '';
    console.log(`[${l.ok ? 'PASS' : 'FAIL'}] ${l.id.padEnd(5)} ${l.title} — ${l.gate}${marks}`);
    if (l.id === 'AUDIT' && l.details?.before) {
      const b = l.details.before;
      const a = l.details.after;
      console.log(`       审计 ${b.lines}→${a.lines} 行 / ${b.bytes}→${a.bytes} 字节 / verifyAudit ${a.ok ? 'ok' : 'BROKEN'}`);
    }
    for (const f of l.findings) console.log(`       ↳ ${f.code} ${f.message}${f.file ? ` (${f.file})` : ''}`);
  }
  console.log(r.summary);
  if (fullResult) console.log(`全套 ${fullResult.pass}/${fullResult.files} PASS / ${fullResult.fail.length} FAIL`);
  if (write) console.log('已写 state/regression.json');
}

process.exitCode = report.ok ? 0 : 1;
