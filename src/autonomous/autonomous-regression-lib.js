// T9 分层回归：证明体验层（T1–T8）的每一次改动都没有污染审计层。
// 铁律：藏的是打扰，不是证据。本模块全程只读审计；行为探针只跑体验层投影，
// 绝不写/删/改 audit.jsonl；不碰 autonomous 总闸，不改配置。
// 三层硬门禁来自 dsh-autonomous-mvp/docs/liveliness-design.md §3。
import fs from 'node:fs';
import path from 'node:path';
import { readAudit, verifyAudit } from './autonomous-audit-lib.js';
import { buildView, writeView } from './autonomous-view-lib.js';

export const REGRESSION_LAYERS = Object.freeze([
  { id: 'AUDIT', title: '审计层不可隐匿', gate: 'verifyAudit ok · 行数只增不减 · 体验层零写接口' },
  { id: 'VIEW', title: '体验层只读投影', gate: '七份投影齐全 · manifest 标记 · 无审计凭据' },
  { id: 'TRUTH', title: '数据真实性', gate: 'δ 关联真实 ep · reason 溯源 DECIDE · 归位溯源 HOMECOMING' },
  { id: 'QUIET', title: '体验层隐匿', gate: '默认折叠 · 动画可关闭 · 无系统推送' }
]);

export const REGRESSION_DEFAULTS = Object.freeze({ enabled: true, maxFindings: 20 });

export function resolveRegressionConfig(cfg = {}) {
  const raw = cfg?.autonomous?.regression;
  if (raw === false) return { ...REGRESSION_DEFAULTS, enabled: false };
  const r = raw && typeof raw === 'object' ? raw : {};
  const num = (v, d, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : d;
  };
  return {
    enabled: r.enabled !== false,
    maxFindings: num(r.maxFindings, REGRESSION_DEFAULTS.maxFindings, 1, 100)
  };
}

function finding(code, message, file = null) {
  return { code, message, file };
}

function short(items, max) {
  const seen = new Set();
  const out = [];
  for (const f of items) {
    const k = `${f.code}|${f.file}|${f.message}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(f);
    if (out.length >= max) break;
  }
  return out;
}

// ── 审计层①：静态纯度扫描 ──────────────────────────────────────────────
// 体验层 lib 不许出现写/删审计的调用。只认调用形态，注释与说明文字不算。
const WRITE_PATTERNS = [
  { re: /append\s*Audit\s*\(/, code: 'APPEND_WRITE', message: '体验层出现写审计函数调用' },
  { re: /writeFileSync\s*\(\s*auditFilePath/, code: 'APPEND_WRITE', message: '体验层直接写审计文件' },
  { re: /appendFileSync\s*\(\s*auditFilePath/, code: 'APPEND_WRITE', message: '体验层直接追加审计文件' },
  { re: /unlinkSync\s*\(\s*auditFilePath/, code: 'DELETE_AUDIT', message: '体验层删除审计文件' },
  { re: /rmSync\s*\(\s*auditFilePath/, code: 'DELETE_AUDIT', message: '体验层删除审计文件' }
];
const PROJECTION_LIBS = ['src/autonomous/autonomous-view-lib.js', 'src/autonomous/autonomous-resource-lib.js'];

export function scanAuditPurity(opts = {}) {
  const sources = opts.sources && typeof opts.sources === 'object' ? opts.sources : null;
  const root = opts.root ? path.resolve(opts.root) : null;
  const findings = [];
  const scanned = [];
  if (sources) {
    for (const [file, src] of Object.entries(sources)) {
      scanned.push(file);
      for (const p of WRITE_PATTERNS) {
        if (p.re.test(String(src))) findings.push(finding(p.code, p.message, file));
      }
    }
  } else if (root) {
    for (const rel of PROJECTION_LIBS) {
      const f = path.join(root, rel);
      if (!fs.existsSync(f)) {
        findings.push(finding('MISSING_LIB', `体验层库缺失：${rel}`, rel));
        continue;
      }
      const src = fs.readFileSync(f, 'utf8');
      scanned.push(rel);
      for (const p of WRITE_PATTERNS) {
        if (p.re.test(src)) findings.push(finding(p.code, p.message, rel));
      }
    }
  }
  return { ok: findings.length === 0, scanned, findings };
}

// ── 审计层②：行为探针 ──────────────────────────────────────────────────
// 在传入的 stateDir 上跑一次真实只读投影（含写 view/），前后比对审计链。
// 行数只增不减、字节只增不减、verifyAudit 前后都 ok。
export function probeAuditMonotonic(stateDir, cfg = {}, opts = {}) {
  const key = opts.hmacKey ?? process.env.DSH_AUDIT_HMAC_KEY ?? null;
  const f = path.join(stateDir, 'audit.jsonl');
  const sizeOf = () => (fs.existsSync(f) ? fs.statSync(f).size : 0);
  const before = verifyAudit(stateDir, { hmacKey: key });
  const bytesBefore = sizeOf();
  const findings = [];
  // 判据注入点：只在测试里模拟「投影期间审计被删」，生产不传，零行为变化。
  if (typeof opts.onBeforeProjection === 'function') opts.onBeforeProjection();
  let view = null;
  try {
    view = buildView(stateDir, cfg);
    // 默认刷新一次体验层投影（只读审计 → 写 view/），保证 VIEW 门禁检查的是最新投影。
    // 判据注入脏/缺投影时传 skipWriteView:true，让检查看到原始状态。
    if (!opts.skipWriteView) writeView(stateDir, view, cfg);
  } catch (e) {
    findings.push(finding('PROJECTION_THROW', `投影构建抛错：${String(e?.message ?? e)}`));
  }
  const after = verifyAudit(stateDir, { hmacKey: key });
  const bytesAfter = sizeOf();
  if (!before.ok) findings.push(finding('AUDIT_BROKEN_BEFORE', '投影前审计链已损坏'));
  if (!after.ok) findings.push(finding('AUDIT_BROKEN_AFTER', '投影后审计链损坏'));
  if (after.lines < before.lines) findings.push(finding('LINES_SHRINK', `审计行数减少 ${before.lines}→${after.lines}`));
  if (bytesAfter < bytesBefore) findings.push(finding('BYTES_SHRINK', `审计字节减少 ${bytesBefore}→${bytesAfter}`));
  return {
    ok: findings.length === 0,
    before: { ok: before.ok, lines: before.lines, bytes: bytesBefore },
    after: { ok: after.ok, lines: after.lines, bytes: bytesAfter },
    findings,
    view
  };
}

// ── 体验层门禁：七份投影 + manifest 只读标记 + 无审计凭据 ────────────────
const PROJECTION_FILES = ['timeline', 'memory', 'memory-cards', 'reasons', 'weights', 'homecoming', 'resource'];
const CREDENTIAL_RE = /"(hash|anchor|prev_hash)"\s*:/;

function checkViewLayer(stateDir) {
  const findings = [];
  const dir = path.join(stateDir, 'view');
  for (const n of PROJECTION_FILES) {
    const f = path.join(dir, `${n}.json`);
    if (!fs.existsSync(f)) {
      findings.push(finding('MISSING_PROJECTION', `投影缺失 view/${n}.json`, n));
      continue;
    }
    let raw;
    try { raw = JSON.parse(fs.readFileSync(f, 'utf8')); }
    catch { findings.push(finding('BAD_PROJECTION', `投影损坏 view/${n}.json`, n)); continue; }
    if (CREDENTIAL_RE.test(JSON.stringify(raw))) {
      findings.push(finding('CREDENTIAL_LEAK', `投影含审计凭据 view/${n}.json`, n));
    }
  }
  const mf = path.join(dir, 'manifest.json');
  if (!fs.existsSync(mf)) findings.push(finding('MISSING_MANIFEST', '投影清单缺失'));
  else {
    try {
      const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
      if (m.source !== 'read-only-projection') findings.push(finding('BAD_MANIFEST', 'manifest 未标记只读投影'));
    } catch { findings.push(finding('BAD_MANIFEST', 'manifest 损坏')); }
  }
  return { ok: findings.length === 0, findings };
}

// ── 数据真实性门禁 ─────────────────────────────────────────────────────
const EP_RE = /^ep-[0-9a-f]{8}$/;

export function checkTruthLayer(view = {}, auditRows = []) {
  const findings = [];
  const rows = Array.isArray(auditRows) ? auditRows : [];
  const weights = Array.isArray(view?.weights) ? view.weights : [];
  const reasons = Array.isArray(view?.reasons) ? view.reasons : [];
  const hc = view?.homecoming && typeof view.homecoming === 'object' ? view.homecoming : null;
  for (const w of weights) {
    if (!w || typeof w !== 'object') continue;
    if (!EP_RE.test(String(w.episodeId ?? ''))) {
      findings.push(finding('EPISODE_REF', `权重卡 episodeId 非法：${String(w.episodeId)}`));
    }
    if (typeof w.delta !== 'number' || !Number.isFinite(w.delta) || w.delta === 0 || Math.abs(w.delta) > 0.5) {
      findings.push(finding('DELTA_TYPE', `权重 δ 非法：${String(w.delta)}`));
    }
  }
  const decideSeqs = new Set(rows
    .filter((r) => r && r.event === 'DECIDE' && Number.isInteger(r.seq))
    .map((r) => r.seq));
  for (const r of reasons) {
    if (!r || typeof r !== 'object') continue;
    if (!Number.isInteger(r.seq) || !decideSeqs.has(r.seq)) {
      findings.push(finding('REASON_SOURCE', `决策原因 seq=${r.seq} 无对应审计 DECIDE`));
    }
  }
  const homeCount = rows.filter((r) => r && r.event === 'HOMECOMING').length;
  if (hc && hc.line && (!hc.eventCount || homeCount === 0)) {
    findings.push(finding('HOMECOMING_SOURCE', '归位台词无对应审计 HOMECOMING'));
  }
  return {
    ok: findings.length === 0,
    findings,
    checked: { weights: weights.length, reasons: reasons.length, homecomingAuditLines: homeCount }
  };
}

// ── 体验层隐匿门禁 ─────────────────────────────────────────────────────
function checkQuietLayer(root) {
  const findings = [];
  let html = '';
  try { html = fs.readFileSync(path.join(root, 'public', 'console.html'), 'utf8'); }
  catch { findings.push(finding('MISSING_HTML', '控制台文件缺失')); return { ok: false, findings }; }
  const at = html.indexOf('id="dailyPaneAutonomous"');
  const pane = at >= 0 ? html.slice(at, at + 4000) : '';
  if (at < 0 || !/<details[\s>]/.test(pane)) findings.push(finding('NOT_FOLDED', '它的一天面板没有默认折叠'));
  if (!/id="autoHomecomingToggle"/.test(html)) findings.push(finding('ANIM_NO_TOGGLE', '归位动画没有关闭开关'));
  const script = html.slice(html.lastIndexOf('<script>'));
  if (/new\s+Notification\s*\(/.test(script)) findings.push(finding('PUSH_API', '体验层出现系统通知接口'));
  return { ok: findings.length === 0, findings };
}

// ── 汇总 ───────────────────────────────────────────────────────────────
export function runLayeredRegression({ stateDir, root, cfg = {}, opts = {} } = {}) {
  const c = resolveRegressionConfig(cfg);
  const sd = path.resolve(stateDir || path.join(process.cwd(), 'state'));
  const rt = path.resolve(root || process.cwd());
  const cap = (xs) => short(xs, c.maxFindings);

  if (!c.enabled) {
    const layers = REGRESSION_LAYERS.map((l) => ({ ...l, ok: true, findings: [], details: { skipped: true } }));
    return { ok: true, at: new Date().toISOString(), layers, summary: '分层回归已关闭（只读取决，不写审计）', disabled: true };
  }

  const purity = scanAuditPurity({ root: rt });
  const probe = probeAuditMonotonic(sd, cfg, opts);
  const auditFindings = [...purity.findings, ...probe.findings];
  const layers = [{
    ...REGRESSION_LAYERS[0],
    ok: auditFindings.length === 0,
    findings: cap(auditFindings),
    details: { scanned: purity.scanned, before: probe.before, after: probe.after }
  }];

  const view = checkViewLayer(sd);
  layers.push({ ...REGRESSION_LAYERS[1], ok: view.ok, findings: cap(view.findings) });

  const truth = checkTruthLayer(probe.view, readAudit(sd));
  layers.push({ ...REGRESSION_LAYERS[2], ok: truth.ok, findings: cap(truth.findings), details: truth.checked });

  const quiet = checkQuietLayer(rt);
  layers.push({ ...REGRESSION_LAYERS[3], ok: quiet.ok, findings: cap(quiet.findings) });

  const ok = layers.every((l) => l.ok);
  const pass = layers.filter((l) => l.ok).length;
  const flag = (id) => (layers.find((l) => l.id === id).ok ? '绿' : '红');
  return {
    ok,
    at: new Date().toISOString(),
    stateDir: sd,
    layers,
    summary: `分层回归 ${pass}/4 层 PASS ｜ 审计层${flag('AUDIT')} ｜ 投影层${flag('VIEW')} ｜ 真实性${flag('TRUTH')} ｜ 隐匿${flag('QUIET')}`
  };
}
