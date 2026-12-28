// 日记归因族探针（10 条）：引号归因、写入时拒绝、事后闸、素材抽样、outbox 中继、校准。
// 2026-12-17 从 src/live-check.mjs 的 behaviorProbes（原 508 行单函数）按探针族搬出。
// 只挪位置不改逻辑：每条探针的 what/expect/run 原文照搬，拆完用 probe-fingerprint 逐字节比对。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkDiaryAttribution as checkDiaryQuotesProbe,
  formatWriteRejection as formatRejectProbe,
  recordDiaryProvenance as recordProvProbe,
  isPureCorrectionText as isPureCorrectionProbe,
  drainProvenanceOutbox as drainOutboxProbe,
} from '../diary-attribution-check.js';
import {
  sampleDayMessages as sampleDayMessagesProbe,
  detectKeyQuotes as detectKeyQuotesProbe,
} from '../diary-material-sampler.js';
import { HERE as _HERE, SRC_ROOT, readAllSrc } from './live-check-probe-utils.mjs';

export function diaryProbes() {
  return [
    {
      // 日记引用归属闸门（2026-12-06）：拿 12-05 那篇真实日记做行为探针——
      // 「他倒是没嫌，只是说『别光发害羞，我不猜』」必须被认成归属硬伤。
      // 判据独立于实现：只要闸门返回 ok=false 且 issues 命中那句就绿。
      id: 'diary-attribution',
      what: '日记归属闸门把「别光发害羞，我不猜」认成归属硬伤（真实 12-05 bug）',
      expect: (r) => r === true,
      run: () => {
        const demo = '他倒是没嫌，只是说「别光发害羞，我不猜」，这话把我噎了一下。'
          + '他说「待会修好，看看能不能让你真看到」。';
        const r = checkDiaryQuotesProbe(demo, '2026-12-05');
        const bad = (r.issues || []).some((i) => String(i.quote).includes('别光发害羞'));
        const okQuote = (r.checked || []).some((i) =>
          String(i.quote).includes('待会修好') && i.verdict === 'ok');
        return r.ok === false && bad && okQuote;
      },
    },
    {
      // 接线探针：模块对但 bridge 没接进审计 prompt，等于没修。
      id: 'diary-attribution-wired',
      what: '归属闸门接进写入端点（写反拒写）+ 素材每条带结构化 speaker',
      expect: (r) => r === true,
      run: () => {
        const s = readAllSrc();
        return /checkDiaryQuotes\(text, day\)/.test(s)
          && /rejectDiaryAttr\(attr, day\)/.test(s)
          && /recordDiaryProvenance\(text, day\)/.test(s)
          && /speaker=\$\{r\.who === 'self'/.test(s);
      },
    },
    {
      // 写时 provenance（2026-12-06）：错误不落盘 + 归属写那一刻绑定成结构化字段。
      // 与 YG 今日原则一致——不要错误出现，而不是错误出现后拦住/更正。
      id: 'diary-writetime-reject',
      what: '写时拒写文案 + provenance sidecar 双轨落盘',
      expect: (r) => r === true,
      run: () => {
        const demo = '他倒是没嫌，只是说「别光发害羞，我不猜」，这话把我噎了一下。';
        const r = checkDiaryQuotesProbe(demo, '2026-12-05');
        const msg = formatRejectProbe(r);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-prov-'));
        const rec = recordProvProbe(demo, '2026-12-05', { provenanceDir: dir });
        let bound = false;
        try {
          const lines = fs.readFileSync(path.join(dir, '2026-12-05.jsonl'), 'utf8').trim().split('\n');
          bound = lines.some((l) => {
            const d = JSON.parse(l);
            return d.claimed === '对方' && d.actual === '我方' && Boolean(d.evidence);
          });
        } catch { /* 没落盘就是没绑上 */ }
        return r.ok === false && /归属写反了，没写进去/.test(msg) && rec.ok === true && bound;
      },
    },
    {
      // 事后闸已拆：审计 prompt 不再注入「机器核验表 + 必须追加更正行」。
      id: 'diary-posthoc-gate-removed',
      what: '审计 prompt 已拆事后归属更正闸（只留视角串位/事实两类）',
      expect: (r) => r === true,
      run: () => {
        const s = readAllSrc();
        const block = (s.split('function buildDiaryAuditPrompt')[1] || '').split('function scheduleDiaryAudit')[0];
        return /只查两类/.test(block)
          && !/机器核验·引用归属|归属硬伤|必须追加更正行/.test(block);
      },
    },
    {
      // 边界①（2026-12-06）：不带引号的转述写反归属，闸门也必须抓到。
      // 这是上一版闸门的真实盲区——只有「」引用被扫，转述直接漏。
      id: 'diary-paraphrase-attribution',
      what: '无引号转述「只是说别光发害羞，我不猜」也被认成归属硬伤',
      expect: (r) => r === true,
      run: () => {
        const demo = '他倒是没嫌，只是说别光发害羞，我不猜，这话把我噎了一下。';
        const r = checkDiaryQuotesProbe(demo, '2026-12-05');
        return r.ok === false && (r.issues || []).some((i) =>
          String(i.quote).includes('别光发害羞') && i.kind === 'paraphrase'
          && String(i.claimed).includes('对方') && String(i.actual).includes('我方'));
      },
    },
    {
      // 边界②（2026-12-06）：关键句不能死在 8 条全局均匀采样里。
      // 用 12-05 真实私聊回放：指定引用句强制补齐 + 自动识别高信号句都要捞到 18:44。
      id: 'diary-material-sampling',
      what: '素材分层采样把 18:44 关键句定向补齐 + 高信号句自动识别',
      expect: (r) => r === true,
      run: () => {
        const file = path.join(SRC_ROOT, '..', 'state', 'chat-days', '2026-12-05.jsonl');
        const rows = fs.readFileSync(file, 'utf8').split('\n')
          .map((l) => { try { return JSON.parse(l); } catch { return null; } })
          .filter((r) => r && String(r.key) === 'private:<qq-id>' && r.text);
        const focused = sampleDayMessagesProbe(rows, { perKey: 8, focusQuotes: ['别光发害羞，我不猜'] });
        const key = detectKeyQuotesProbe(rows);
        return focused.some((r) => String(r.text).includes('别光发害羞'))
          && key.some((t) => String(t).includes('我不猜'));
      },
    },
    {
      // 接线探针：采样模块写对了但 bridge 没用，等于没修。
      id: 'diary-boundary-wired',
      what: 'bridge 素材通道接分层采样 + 审计把日记引用句定向补进素材',
      expect: (r) => r === true,
      run: () => {
        const s = readAllSrc();
        return /sampleDayMessages\(list, \{ perKey, focusQuotes: quotes \}\)/.test(s)
          && /detectKeyQuotes/.test(s)
          && /buildDayMaterial\(day, \{ focusQuotes: collectDiaryQuotes\(diaryText, day\) \}\)/.test(s);
      },
    },
    {
      // 四条边界（2026-12-06 第三次边界优化）：sidecar 可靠性 + 拒写带原文 + 豁免收紧。
      id: 'diary-write-edge-wired',
      what: '写时四边界：sidecar 幂等/outbox/verifiedAt + 拒写带日档原文 + 纯更正豁免',
      expect: (r) => r === true,
      run: () => {
        const demo = '他倒是没嫌，只是说「别光发害羞，我不猜」，这话把我噎了一下。';
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-edge-'));
        const file = path.join(dir, '2026-12-05.jsonl');
        const a = recordProvProbe(demo, '2026-12-05', { provenanceDir: dir });
        const n1 = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).length : 0;
        const b = recordProvProbe(demo, '2026-12-05', { provenanceDir: dir });
        const n2 = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).length : 0;
        let provOK = a.ok === true && b.ok === true && n1 > 0 && n2 === n1;
        try {
          const d = JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n')[0]);
          provOK = provOK && Boolean(d.verifiedAt) && /chat-days/.test(String(d.sourceRef));
        } catch { provOK = false; }
        const badDir = path.join(dir, 'a-file');
        fs.writeFileSync(badDir, 'x', 'utf8');
        const obDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-ob-'));
        const f = recordProvProbe(demo, '2026-12-05', { provenanceDir: badDir, outboxDir: obDir });
        const outboxOK = f.ok === false && fs.readdirSync(obDir).some((x) => /outbox/.test(x));
        const rej = formatRejectProbe(checkDiaryQuotesProbe(demo, '2026-12-05'), '2026-12-05');
        const rejectOK = /日档原文/.test(rej) && /18:44:42/.test(rej);
        const pureOK = isPureCorrectionProbe('- 更正：改一下') === true
          && isPureCorrectionProbe('正文一句\n- 更正：改一下') === false;
        const s = readAllSrc();
        const wired = /isPureCorrectionText\(text\)/.test(s)
          && /rejectDiaryAttr\(attr, day\)/.test(s)
          && !/!\/\^-\\s*更正：\/m\.test\(text\)/.test(s);
        return provOK && outboxOK && rejectOK && pureOK && wired;
      },
    },
    {
      // 第四次边界优化：outbox 消费端 + 截断头尾保留（社区 transactional outbox）。
      id: 'diary-outbox-relay',
      what: 'outbox relay 能补写 provenance + 超上限进 DLQ + bridge 写后 drain + 截断保头尾',
      expect: (r) => r === true,
      run: () => {
        const demo = '他倒是没嫌，只是说「别光发害羞，我不猜」，这话把我噎了一下。';
        const inDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-ob-relay-'));
        const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-ob-main-'));
        const blocked = path.join(inDir, 'blocked');
        fs.writeFileSync(blocked, 'x', 'utf8');
        recordProvProbe(demo, '2026-12-05', { provenanceDir: blocked, outboxDir: inDir });
        const r = drainOutboxProbe({ outboxDir: inDir, provenanceDir: outDir });
        let copied = false;
        try {
          copied = fs.readFileSync(path.join(outDir, '2026-12-05.jsonl'), 'utf8')
            .includes('别光发害羞，我不猜');
        } catch { /* 没补写 */ }
        // DLQ：造一条超上限项（attempts=5 + 退避已过）
        const dlqIn = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-ob-dlq-'));
        const dlqOut = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-ob-dlqmain-'));
        fs.writeFileSync(
          path.join(dlqIn, 'outbox-pending-2026-12-05.jsonl'),
          `${JSON.stringify({ date: '2026-12-05', quote: '超限引用', attempts: 5, nextAttemptAt: new Date(Date.now() - 1000).toISOString() })}\n`,
          'utf8',
        );
        const d = drainOutboxProbe({ outboxDir: dlqIn, provenanceDir: dlqOut });
        const dlqOK = d.deadLettered > 0 && fs.readdirSync(dlqIn).some((f) => /failed/.test(f));
        const s = readAllSrc();
        const bm = (s.split('function buildDayMaterial')[1] || '').split('function buildDiaryNightPrompt')[0];
        const wired = /drainProvenanceOutbox\(\)/.test(s)
          && /slice\(0, head\)/.test(bm) && /slice\(-tail\)/.test(bm);
        return r.published > 0 && copied && dlqOK && wired;
      },
    },
    {
      // 第五次边界优化：置信度校准——多处命中/混杂说话人弃答，不硬报。
      // （社区 Reality Monitoring 模式B：置信度与正确性脱钩；Abstention AR/HR）
      id: 'diary-attribution-calibrated',
      what: '多处命中/模糊命中弃答进 uncertain + 精确单条仍硬报 + 源码消费 ambiguous',
      expect: (r) => r === true,
      run: () => {
        const day = '2026-12-04';
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-cal-'));
        fs.writeFileSync(path.join(dir, `${day}.jsonl`), [
          JSON.stringify({ t: Date.parse('2026-12-04T09:00:00+08:00'), who: 'self', text: '今天天气不错，出去走走吧' }),
          JSON.stringify({ t: Date.parse('2026-12-04T09:05:00+08:00'), who: 'other', text: '今天天气不错，出去走走吧' }),
        ].join('\n') + '\n', 'utf8');
        const amb = checkDiaryQuotesProbe('他说「今天天气不错，出去走走吧」，我记下了。', day, { chatDayDir: dir });
        const abstained = amb.ok === true
          && (amb.uncertain || []).some((u) => String(u.quote).includes('今天天气不错') && /多处|弃答|不可判/.test(String(u.why || '')))
          && !(amb.issues || []).some((i) => String(i.quote).includes('今天天气不错'));
        const hard = checkDiaryQuotesProbe('他倒是没嫌，只是说「别光发害羞，我不猜」，这话把我噎了一下。', '2026-12-05');
        const stillHard = hard.ok === false && (hard.issues || []).some((i) => String(i.quote).includes('别光发害羞'));
        const s = fs.readFileSync(path.join(SRC_ROOT, 'diary-attribution-check.js'), 'utf8');
        const consumes = /if \(actual\.ambiguous\)/.test(s) && /verdict: 'AMBIGUOUS'/.test(s);
        return abstained && stillHard && consumes;
      },
    },
  ];
}
