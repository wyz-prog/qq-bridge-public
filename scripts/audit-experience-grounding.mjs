// 经验存疑审计：默认用语义库（text-embedding-v4）自动核对 evidence 还能不能在最近对话里落地。
// 只标 suspect + 写审计，**不删条目、不改内容**——要删由老大/她自己拍板（qq_learn_forget）。
//
// 判据（默认语义）：
//   semanticSim = evidence 向量 vs 最近对话各句向量的最大余弦
//   lexical     = 原 bigram 字面覆盖率
//   双低（semantic<0.42 且 lexical<0.35）才标 suspect——防语义泛化误判
//   embedding 不可用 → 自动降级回字面口径（covered<0.6），不中断
//
// 用法：
//   node scripts/audit-experience-grounding.mjs                 # 最近 3 天，语义审计
//   node scripts/audit-experience-grounding.mjs --days 7        # 最近 7 天
//   node scripts/audit-experience-grounding.mjs --key private:<qq-id>
//   node scripts/audit-experience-grounding.mjs --json          # 机器可读
//   node scripts/audit-experience-grounding.mjs --lexical       # 强制字面口径（不花 embedding）
//   node scripts/audit-experience-grounding.mjs --auto          # 事件钩子静默模式（只写审计）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  auditGrounding,
  auditGroundingSemantic,
  loadExperiences,
  resolveExperienceConfig
} from '../src/experience/experience-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
const DAYS_DIR = path.join(STATE, 'chat-days');

const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const days = Math.max(1, Number(arg('--days', 3)) || 3);
const keyFilter = arg('--key', '');
const asJson = argv.includes('--json');
const lexicalOnly = argv.includes('--lexical');
const auto = argv.includes('--auto');

// 收集最近 N 天的对话文本（按文件名日期排序，只取文本字段）
function collectTranscript() {
  let files = [];
  try { files = fs.readdirSync(DAYS_DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort(); } catch { return ''; }
  const picked = files.slice(-days);
  const parts = [];
  for (const f of picked) {
    const lines = fs.readFileSync(path.join(DAYS_DIR, f), 'utf8').split('\n').filter(Boolean);
    for (const line of lines) {
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (keyFilter && m.key && m.key !== keyFilter && m.sessionKey && m.sessionKey !== keyFilter) continue;
      const text = String(m.text ?? m.plain ?? m.content ?? '');
      if (text) parts.push(text);
    }
  }
  return parts.join(' ');
}

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const ecfg = resolveExperienceConfig(cfg);
const store = loadExperiences(STATE, ecfg);
const transcript = collectTranscript();

if (!transcript) {
  if (!auto) {
    const out = { ok: false, reason: 'no-transcript', note: `最近 ${days} 天没有可用对话文本，跳过审计（不会误标）。` };
    console.log(asJson ? JSON.stringify(out, null, 2) : out.note);
  }
  process.exit(0);
}

const result = lexicalOnly
  ? auditGrounding(STATE, transcript, { ecfg })
  : await auditGroundingSemantic(STATE, transcript, {
      ecfg,
      options: auto ? {} : { log: (s) => console.log('  [语义库]', String(s).slice(0, 200)) }
    });

const byId = new Map(store.items.map((it) => [it.id, it]));
const report = {
  ok: true,
  at: new Date().toISOString(),
  days,
  keyFilter: keyFilter || '(all)',
  transcriptChars: transcript.length,
  method: result.method || 'lexical',
  model: result.model || null,
  degraded: !!result.degraded,
  sentences: result.sentences || null,
  usage: result.usage || null,
  total: result.checked,
  suspectCount: result.suspects.length,
  suspects: result.suspects.map((s) => {
    const it = byId.get(s.id) || {};
    return {
      id: s.id, scene: s.scene, covered: s.covered,
      semanticSim: s.semanticSim ?? null, method: s.method || result.method || 'lexical',
      action: String(it.action || '').slice(0, 60),
      evidence: String(it.evidence || '').slice(0, 80)
    };
  })
};

if (auto) {
  // 事件钩子静默模式：审计流水已落 suspect.jsonl，不污染重启日志。
  process.exit(0);
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const engine = report.method === 'semantic'
    ? `语义库 ${report.model}（${report.sentences} 句对话）`
    : report.degraded ? '字面兜底（语义库不可用）' : '字面口径';
  console.log(`经验存疑审计 · 最近 ${days} 天 · ${engine} · ${report.total} 条经验 · ${report.suspectCount} 条存疑\n`);
  if (!report.suspects.length) {
    console.log('  没有对不上的经验，全部证据都能在最近对话里落地。');
  } else {
    for (const s of report.suspects) {
      const sim = s.semanticSim === null ? '-' : s.semanticSim;
      console.log(`  [语义 ${sim} / 字面 ${s.covered}] ${s.id} 「${s.scene}」→ ${s.action}`);
      console.log(`         原话：${s.evidence}`);
    }
    console.log('\n只是标记，没删任何东西。要删就用 qq_learn_forget 传 id；审计流水在 state/experience/suspect.jsonl');
  }
  if (report.degraded) console.log('\n提示：语义库这轮没连上（可能无凭据或网络），已按字面口径审计，不影响经验本身。');
}
