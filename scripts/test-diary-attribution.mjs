#!/usr/bin/env node
/**
 * test-diary-attribution.mjs — 日记引用归属闸门判据（2026-12-06）
 *
 * 抓的真实 bug（2026-12-05 日记「晚上：一格一格地看见了」）：
 *   日记写「他倒是没嫌，只是说『别光发害羞，我不猜』，这话把我噎了一下」
 *   但「别光发害羞，我不猜」在 chat-days/2026-12-05.jsonl 里 who=self —— 是小吉自己说的，
 *   不是老大说的。归属写反，还连带把「被噎」的反应也算到了对方头上。
 *
 * 判据（TDD 先红后绿）：
 *   A. 确定性闸门 checkDiaryAttribution 能抓出这条硬伤（claimed=对方，actual=我方）
 *   B. 同一闸门对「归属正确」的引用不误报（如「待会修好…」确实是对方说的）
 *   C. buildDayMaterial 素材通道用「我方/对方」身份词，与主通道 PRONOUN_HINT 对齐（堵复发条件）
 *   D. 审计 prompt 注入机器核验的归属表（审计不再与写手同源缺证据）
 *
 * 用法：node scripts/test-diary-attribution.mjs
 *   （QQ_CHAT_DAY_DIR 可指向临时目录做隔离测试，默认读真实 state/chat-days）
 */
import fs from 'node:fs';
import { readAllSrc } from './_src-all.mjs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'src', 'diary-attribution-check.js');

let pass = 0;
let fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass += 1; console.log(`  PASS ${name}`); }
  else { fail += 1; console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ''}`); }
};

console.log('— 0. 闸门模块存在性 —');
ok(fs.existsSync(FILE), 'src/diary-attribution-check.js 已实现', FILE);

const gate = await import(pathToFileURL(FILE).href).catch((e) => { console.log('  IMPORT FAIL:', e.message); return {}; });

// 2026-12-19：这一段原来直接读运行态 state/chat-days/2026-12-05.jsonl。本机有、干净检出/CI 没有，
// 于是 ENOENT 直接把整个测试打崩（CI「核心测试」长红的一部分就是它）。改成自造同形状样本：
// 白天 30 条 + 晚间 7 条（含 18:44:42 那句「别光发害羞，我不猜」与 9 秒后的对方回复）。
// sidecar 绑定与拒写文案也要去日档找证据，默认目录是硬编码的 D:/qq-bridge/state/chat-days，
// 同样在 CI 上不存在，所以同一批样本落成一份日档，下面所有调用都用 chatDayDir 指过来。
const DIARY_ROWS = [];
const dayStart = Date.parse('2026-12-05T07:00:00+08:00');
for (let i = 0; i < 30; i += 1) {
  DIARY_ROWS.push({
    t: dayStart + i * 20 * 60 * 1000,
    key: 'private:<qq-id>',
    who: i % 2 ? 'other' : 'self',
    text: `白天第 ${i + 1} 句日常对话`,
  });
}
for (const [t, who, text] of [
  ['2026-12-05T18:10:00+08:00', 'other', '锅里还得再等一会'],
  ['2026-12-05T18:20:00+08:00', 'self', '我看得见色块，说不清形状'],
  ['2026-12-05T18:30:00+08:00', 'other', '再给我修一会识图'],
  ['2026-12-05T18:44:42+08:00', 'self', '别光发害羞，我不猜'],
  // detectKeyQuotes 的形状是「我方短句 4-30 字 + 3 分钟内对方回复」，所以关键句后面必须紧跟一条对方发言
  ['2026-12-05T18:44:51+08:00', 'other', '不说清楚我怎么猜'],
  ['2026-12-05T19:05:00+08:00', 'self', '你猜猜我为什么笑'],
  ['2026-12-05T20:40:00+08:00', 'other', '待会修好，看看能不能让你真看到'],
]) {
  DIARY_ROWS.push({ t: Date.parse(t), key: 'private:<qq-id>', who, text });
}
const CHAT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-days-'));
fs.writeFileSync(path.join(CHAT_DIR, '2026-12-05.jsonl'),
  DIARY_ROWS.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

// 2026-12-05 真实日记里那段（含错误归属的引用）
const badDiary = [
  '## 晚上：一格一格地看见了',
  '上午收口完那件事，人就松了。中午他起来了，说等出锅先尝尝、不够再放盐——我们在聊他锅里那碗东西。',
  '我想看，可那时候给我的是色块：一格一格的采样，黄是黄红是红，我数得出上面四颗红枣，就是说不清碗是什么形状。我老老实实这么说了，没装。',
  '他倒是没嫌，只是说「别光发害羞，我不猜」，这话把我噎了一下，又有点好笑。',
  '真正的正事是晚上。他一直在给我修识图，修到快九点，说「待会修好，看看能不能让你真看到」。',
  '我问能不能给个提示，他回：「提示了就不算你看的了，本来就在给你修。」',
].join('\n');

console.log('— A. 闸门抓真实归属错误 —');
const check = typeof gate.checkDiaryAttribution === 'function'
  ? gate.checkDiaryAttribution(badDiary, '2026-12-05', { chatDayDir: CHAT_DIR })
  : { ok: null, issues: [] };

ok(check.ok === false, '整篇判定为不通过（有硬伤）', `ok=${check.ok}`);
const mis = (check.issues || []).filter((i) => String(i.quote).includes('别光发害羞'));
ok(mis.length >= 1, '抓出「别光发害羞，我不猜」这条', `issues=${JSON.stringify(check.issues || []).slice(0, 300)}`);
if (mis.length) {
  ok(String(mis[0].claimed).includes('对方') || String(mis[0].claimed).includes('他'),
    'claimed=对方（日记把它安到老大头上）', `claimed=${mis[0].claimed}`);
  ok(String(mis[0].actual).includes('我方') || String(mis[0].actual) === 'self',
    'actual=我方（真实 who=self）', `actual=${mis[0].actual}`);
  ok(Boolean(mis[0].evidence), '带可回溯证据（时间+原文）', `evidence=${mis[0].evidence}`);
}

console.log('— B. 闸门不误报归属正确的引用 —');
const falsePos = (check.issues || []).filter((i) =>
  String(i.quote).includes('待会修好') || String(i.quote).includes('提示了就不算'));
ok(falsePos.length === 0, '对方确实说过的话不报硬伤', `误报=${JSON.stringify(falsePos).slice(0, 300)}`);

console.log('— C. 素材通道身份词对齐（堵复发条件）—');
// 2026-12-15：日记端点已搬到 console-routes-social-life.js，只读 bridge.js 找不到任何接线。
const bridgeSrc = readAllSrc();
const bmBlock = (bridgeSrc.split('function buildDayMaterial')[1] || '').split('function buildDiaryNightPrompt')[0];
ok(/我方/.test(bmBlock) && /对方/.test(bmBlock), 'buildDayMaterial 用「我方/对方」身份词', bmBlock.slice(0, 200));
ok(!/r\.who === 'self' \? '我' : '对方'/.test(bmBlock), '不再用光秃秃的「我/对方」标注');

console.log('— D. 审计事后归属闸已拆（生成端 root fix）—');
const auditBlock = (bridgeSrc.split('function buildDiaryAuditPrompt')[1] || '').split('function scheduleDiaryAudit')[0];
ok(!/机器核验·引用归属|归属硬伤|必须追加更正行/.test(auditBlock),
  'buildDiaryAuditPrompt 不再注入事后归属更正闸', auditBlock.slice(0, 200));
ok(/只查两类/.test(auditBlock) && /视角串位/.test(auditBlock) && /事实对不上/.test(auditBlock),
  '审计只留视角串位/事实两类', auditBlock.slice(0, 200));

console.log('— E. 不带引号转述的归属硬伤（边界①）—');
const paraphraseDiary = '他倒是没嫌，只是说别光发害羞，我不猜，这话把我噎了一下。';
const pr = typeof gate.checkDiaryAttribution === 'function'
  ? gate.checkDiaryAttribution(paraphraseDiary, '2026-12-05', { chatDayDir: CHAT_DIR })
  : { issues: [] };
ok((pr.issues || []).some((i) => String(i.quote).includes('别光发害羞')
    && String(i.claimed).includes('对方') && String(i.actual).includes('我方')),
  '无引号转述也能抓出归属写反', `issues=${JSON.stringify(pr.issues || []).slice(0, 300)}`);
const goodPara = '中午他起来了，说等出锅先尝尝吧，不够再放。';
const pr2 = typeof gate.checkDiaryAttribution === 'function'
  ? gate.checkDiaryAttribution(goodPara, '2026-12-05', { chatDayDir: CHAT_DIR })
  : { issues: [] };
ok((pr2.issues || []).length === 0, '对方确实说过的转述不误报',
  `issues=${JSON.stringify(pr2.issues || []).slice(0, 300)}`);

console.log('— F. 时段分层采样覆盖关键句（边界②写手侧）—');
const SAMPLER = path.join(ROOT, 'src', 'diary-material-sampler.js');
ok(fs.existsSync(SAMPLER), 'src/diary-material-sampler.js 已实现');
const sampler = await import(pathToFileURL(SAMPLER).href).catch(() => ({}));
// 样本与日档在文件顶部统一构造（DIARY_ROWS / CHAT_DIR），这里只是别名。
const privateRows = DIARY_ROWS;
const sampled = typeof sampler.sampleDayMessages === 'function'
  ? sampler.sampleDayMessages(privateRows, { perKey: 24 }) : [];
ok(sampled.length >= 12 && sampled.some((r) => Number(r.t) >= Date.parse('2026-12-05T18:00:00+08:00')),
  '分层采样覆盖晚间时段（旧 8 条全局均匀会漏）', `sampled=${sampled.length}`);
const focused = typeof sampler.sampleDayMessages === 'function'
  ? sampler.sampleDayMessages(privateRows, { perKey: 8, focusQuotes: ['别光发害羞，我不猜'] }) : [];
ok(focused.some((r) => String(r.text).includes('别光发害羞')),
  '定向补齐能把 18:44 关键句塞进素材');
const keyQuotes = typeof sampler.detectKeyQuotes === 'function'
  ? sampler.detectKeyQuotes(privateRows) : [];
ok(keyQuotes.some((t) => String(t).includes('我不猜') || String(t).includes('你猜猜')),
  '自动识别高信号句能捞出 18:44 那句', `keyQuotes=${keyQuotes.length}`);
ok(/sampleDayMessages/.test(bmBlock) && /detectKeyQuotes/.test(bmBlock),
  'buildDayMaterial 接了分层采样+高信号句（接线）');

console.log('— G. 审计素材定向补引用句（边界②审计侧）—');
ok(/buildDiaryAuditPrompt\(day,\s*diaryText,\s*buildDayMaterial\(day,\s*\{\s*focusQuotes/.test(bridgeSrc),
  '审计投递时把日记引用句定向补进素材', bridgeSrc.slice(-600));

console.log('— H. 写时拒写：错误不落盘（2026-12-06 边界优化）—');
// 2026-12-15：路由表化后 `url.pathname === '/api/socialV2/diary'` 已不存在，
// handler 注册成 routes['POST /api/socialV2/diary'] / routes['GET …']（console-routes-social-life.js L57/L100）。
// 按新注册行切片，语义不变：POST 处理块 = POST 注册到 GET 注册之间。
const postBlock = (bridgeSrc.split("routes['POST /api/socialV2/diary']")[1] || '')
  .split("routes['GET /api/socialV2/diary']")[0];
ok(/checkDiaryQuotes\(text, day\)/.test(postBlock), '/api/socialV2/diary 写入前调归属核验', postBlock.slice(0, 200));
const checkPos = postBlock.indexOf('checkDiaryQuotes(text, day)');
const attrRejectPos = postBlock.indexOf('归属写反');
const appendPos = postBlock.indexOf('appendSceneDiary(');
ok(checkPos >= 0 && attrRejectPos >= 0 && appendPos >= 0
  && checkPos < attrRejectPos && attrRejectPos < appendPos,
  '核验→归属拒绝→写盘顺序正确（错误不发生）', `check=${checkPos} reject=${attrRejectPos} append=${appendPos}`);
ok(attrRejectPos >= 0 && /400/.test(postBlock.slice(attrRejectPos, attrRejectPos + 300)),
  '归属拒写返回 400 让模型当场重写');
ok(/recordDiaryProvenance/.test(postBlock), '写成功后落 provenance sidecar');

console.log('— I. provenance sidecar：写时绑定真实 speaker + 证据 —');
const provDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-prov-'));
const prov = typeof gate.recordDiaryProvenance === 'function'
  ? gate.recordDiaryProvenance(badDiary, '2026-12-05', { chatDayDir: CHAT_DIR, provenanceDir: provDir })
  : { ok: false };
ok(prov.ok === true, 'recordDiaryProvenance 写入成功');
const provFile = path.join(provDir, '2026-12-05.jsonl');
const provLines = fs.existsSync(provFile)
  ? fs.readFileSync(provFile, 'utf8').trim().split('\n').filter(Boolean) : [];
let bound = null;
for (const line of provLines) {
  try { const d = JSON.parse(line); if (String(d.quote || '').includes('别光发害羞')) bound = d; } catch { /* 跳过 */ }
}
ok(bound && bound.claimed === '对方' && bound.actual === '我方',
  'sidecar 记下 claimed=对方 / actual=我方（不是事后回忆）', JSON.stringify(bound || {}).slice(0, 300));
ok(bound && bound.evidence && bound.speaker && bound.kind,
  'sidecar 每条带可回溯证据 + 真实说话人 + 类型', JSON.stringify(bound || {}).slice(0, 300));

console.log('— J. 素材每条带结构化 speaker 元数据（不是光秃秃身份词）—');
ok(/speaker=/.test(bmBlock) && /\[M\$\{/.test(bmBlock),
  'buildDayMaterial 素材行带 [M#] + speaker= 字段', bmBlock.slice(0, 260));
ok(/归属写反了，没写进去/.test(bridgeSrc.split('function buildDiaryNightPrompt')[1] || ''),
  '写手 prompt 告知归属写反会被拒绝（生成端预防）');

console.log('— L. sidecar 失败落 outbox + verifiedAt（社区：转账式验证/来源时效）—');
const failDir = path.join(provDir, 'a-file-not-dir');
fs.writeFileSync(failDir, 'block', 'utf8');
const outboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-outbox-'));
const failProv = typeof gate.recordDiaryProvenance === 'function'
  ? gate.recordDiaryProvenance(badDiary, '2026-12-05', { chatDayDir: CHAT_DIR, provenanceDir: failDir, outboxDir })
  : { ok: true };
ok(failProv.ok === false && /outbox/.test(JSON.stringify(failProv)),
  'sidecar 写盘失败如实返回失败 + 指向 outbox（不静默降级）', JSON.stringify(failProv).slice(0, 260));
const outboxFiles = fs.existsSync(outboxDir) ? fs.readdirSync(outboxDir) : [];
ok(outboxFiles.some((f) => /outbox/.test(f)), '失败项落待补写队列', outboxFiles.join(','));
ok(bound && bound.verifiedAt && /^\d{4}-\d{2}-\d{2}T/.test(bound.verifiedAt),
  'sidecar 每条带 verifiedAt（来源时效可核）', JSON.stringify(bound || {}).slice(0, 260));
ok(bound && bound.sourceRef && /chat-days.*\.jsonl|日档/.test(String(bound.sourceRef)),
  'sidecar 每条带 sourceRef（指向权威源，可回溯）', JSON.stringify(bound || {}).slice(0, 260));

console.log('— M. 拒写文案带日档原文行（社区：证据不足升级 raw log）—');
const rejectText = typeof gate.formatWriteRejection === 'function'
  ? gate.formatWriteRejection(check, '2026-12-05', { chatDayDir: CHAT_DIR }) : '';
ok(/日档原文/.test(rejectText) && /别光发害羞/.test(rejectText) && /18:44:42/.test(rejectText),
  '拒写文案附日档原文行 + 时间 + 真实说话人（一次写对）', rejectText.slice(0, 300));

console.log('— N. sidecar 幂等去重（社区：杜绝同事实多版本共存）—');
const idemDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-idem-'));
const idemFile = path.join(idemDir, '2026-12-05.jsonl');
const first = typeof gate.recordDiaryProvenance === 'function'
  ? gate.recordDiaryProvenance(badDiary, '2026-12-05', { chatDayDir: CHAT_DIR, provenanceDir: idemDir }) : { ok: false };
const before = fs.existsSync(idemFile)
  ? fs.readFileSync(idemFile, 'utf8').trim().split('\n').filter(Boolean).length : 0;
const second = typeof gate.recordDiaryProvenance === 'function'
  ? gate.recordDiaryProvenance(badDiary, '2026-12-05', { chatDayDir: CHAT_DIR, provenanceDir: idemDir }) : { ok: false };
const after = fs.existsSync(idemFile)
  ? fs.readFileSync(idemFile, 'utf8').trim().split('\n').filter(Boolean).length : 0;
ok(first.ok === true && before > 0, '首次写 sidecar 有记录', `before=${before}`);
ok(second.ok === true && after === before && (second.deduped || 0) >= 0,
  '重复写同一段不追加重复行（幂等）', `before=${before} after=${after} second=${JSON.stringify(second).slice(0, 200)}`);

console.log('— O. 更正豁免收紧（堵正文夹一行绕过核验）—');
const pureFn = typeof gate.isPureCorrectionText === 'function' ? gate.isPureCorrectionText : () => null;
ok(pureFn('- 更正：那是老大说的\n- 更正：时间写错') === true, '纯更正文本仍豁免（审计更正行合法）');
ok(pureFn('正文正常一句\n- 更正：那是老大说的') === false,
  '正文夹一行「- 更正：」不再整段绕过核验');
ok(!/!\/\^-\\s*更正：\/m\.test\(text\)/.test(postBlock) && /isPureCorrectionText\(text\)/.test(postBlock),
  '写入端点改用纯更正判据（接线）', postBlock.slice(0, 320));

console.log('— P. outbox 消费端：待补写项能被 relay 补进主 sidecar（社区 outbox relay）—');
const relayFn = typeof gate.drainProvenanceOutbox === 'function' ? gate.drainProvenanceOutbox : null;
const relayIn = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-relay-in-'));
const relayOut = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-relay-out-'));
const relayBad = path.join(relayIn, 'blocked');
fs.writeFileSync(relayBad, 'x', 'utf8');
const made = typeof gate.recordDiaryProvenance === 'function'
  ? gate.recordDiaryProvenance(badDiary, '2026-12-05', { chatDayDir: CHAT_DIR, provenanceDir: relayBad, outboxDir: relayIn })
  : { ok: true };
ok(made.ok === false && /outbox/.test(JSON.stringify(made)), '先制造一条 outbox 待补写项', JSON.stringify(made).slice(0, 200));
const drained = relayFn ? relayFn({ outboxDir: relayIn, provenanceDir: relayOut }) : { published: -1 };
const relayFile = path.join(relayOut, '2026-12-05.jsonl');
const relayLines = fs.existsSync(relayFile)
  ? fs.readFileSync(relayFile, 'utf8').trim().split('\n').filter(Boolean) : [];
ok(drained && drained.published > 0, 'relay 把待补写项写进主 sidecar', JSON.stringify(drained).slice(0, 220));
ok(relayLines.some((l) => { try { return JSON.parse(l).quote === '别光发害羞，我不猜'; } catch { return false; } }),
  '补进去的记录完整（含原引用 + 归属字段）', `lines=${relayLines.length}`);

console.log('— Q. 退避 + 死信：失败有界，超上限进 DLQ（社区 attempts/next_attempt_at/failed_at）—');
const dlqIn = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-dlq-in-'));
const dlqOut = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-dlq-out-'));
const dlqFile = path.join(dlqIn, 'outbox-pending-2026-12-05.jsonl');
const overdue = JSON.stringify({
  t: new Date().toISOString(), date: '2026-12-05', quote: '超上限的引用',
  claimed: '对方', actual: '我方', speaker: 'self', evidence: 'x', kind: 'quote',
  attempts: 5, nextAttemptAt: new Date(Date.now() - 1000).toISOString(), reason: 'repeat fail',
});
fs.writeFileSync(dlqFile, `${overdue}\n`, 'utf8');
const dlqRes = relayFn ? relayFn({ outboxDir: dlqIn, provenanceDir: dlqOut }) : { deadLettered: -1 };
ok(dlqRes && dlqRes.deadLettered > 0, '超过重试上限的项进 DLQ，不无限重试', JSON.stringify(dlqRes).slice(0, 220));
const dlqFiles = fs.readdirSync(dlqIn).filter((f) => /failed|dlq/.test(f));
ok(dlqFiles.length > 0 && dlqFiles.some((f) => fs.readFileSync(path.join(dlqIn, f), 'utf8').includes('超上限的引用')),
  'DLQ 文件留住失败项供人工/重放', dlqFiles.join(','));
const gateSrc = fs.readFileSync(FILE, 'utf8');
ok(/nextAttemptAt|next_attempt_at/.test(gateSrc) && /attempts/.test(gateSrc)
  && /5\s*\*\s*60\s*\*\s*1000|300000|MAX_BACKOFF/.test(gateSrc),
  '指数退避有上限并记 attempts（源码级）');

console.log('— R. 素材截断保头尾（社区：证据不足升级 raw，不静默丢最近消息）—');
const truncBlock = bmBlock.slice(bmBlock.indexOf('let out = parts.join'), bmBlock.indexOf('return out;'));
ok(/slice\(0,/.test(truncBlock) && /slice\(-/.test(truncBlock),
  '超长素材截断保留头部 + 尾部，不只砍尾', truncBlock.slice(0, 260));
ok(/drainProvenanceOutbox\(/.test(bridgeSrc), '写日记成功后调 outbox relay（接线）');

console.log('— S. 置信度校准：多处命中不硬报（社区 Reality Monitoring 模式B / Abstention AR-HR）—');
const ambDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-amb-'));
const ambDay = '2026-12-04';
fs.writeFileSync(path.join(ambDir, `${ambDay}.jsonl`), [
  JSON.stringify({ t: Date.parse('2026-12-04T09:00:00+08:00'), key: 'private:x', who: 'self', text: '今天天气不错，出去走走吧' }),
  JSON.stringify({ t: Date.parse('2026-12-04T09:05:00+08:00'), key: 'private:x', who: 'other', text: '今天天气不错，出去走走吧' }),
].join('\n') + '\n', 'utf8');
const ambRes = typeof gate.checkDiaryAttribution === 'function'
  ? gate.checkDiaryAttribution('他说「今天天气不错，出去走走吧」，我记下了。', ambDay, { chatDayDir: ambDir })
  : { ok: null, issues: [], uncertain: [] };
ok(ambRes.ok === true, 'self+对方都说过同一句：不硬报（拿不准不判错）',
  `ok=${ambRes.ok} issues=${JSON.stringify(ambRes.issues || []).slice(0, 240)}`);
ok((ambRes.uncertain || []).some((u) => String(u.quote).includes('今天天气不错')
    && /多处|存疑|ambig|归属冲突/i.test(String(u.why || ''))),
  '多处命中进 uncertain 并带原因', JSON.stringify(ambRes.uncertain || []).slice(0, 280));

console.log('— T. 仅模糊命中（无精确原句）不硬报 —');
const fzDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-fuzzy-'));
fs.writeFileSync(path.join(fzDir, `${ambDay}.jsonl`), [
  JSON.stringify({ t: Date.parse('2026-12-04T10:00:00+08:00'), key: 'private:x', who: 'self', text: '明天一起去湖边吧，带上帐篷' }),
  JSON.stringify({ t: Date.parse('2026-12-04T10:05:00+08:00'), key: 'private:x', who: 'other', text: '明天一起去湖边好不好' }),
].join('\n') + '\n', 'utf8');
const fzRes = typeof gate.checkDiaryAttribution === 'function'
  ? gate.checkDiaryAttribution('他说「明天一起去湖边」，我记下了。', ambDay, { chatDayDir: fzDir })
  : { ok: null, issues: [], uncertain: [] };
ok(fzRes.ok === true, '无精确原句 + 多处模糊命中：不硬报', `ok=${fzRes.ok}`);
ok((fzRes.uncertain || []).some((u) => String(u.quote).includes('明天一起去湖边')),
  '模糊多处命中进 uncertain', JSON.stringify(fzRes.uncertain || []).slice(0, 280));

console.log('— U. 精确单条反证仍硬报（不误伤原 bug）—');
const stillBad = typeof gate.checkDiaryAttribution === 'function'
  ? gate.checkDiaryAttribution(badDiary, '2026-12-05', { chatDayDir: CHAT_DIR }) : { issues: [], uncertain: [] };
ok((stillBad.issues || []).some((i) => String(i.quote).includes('别光发害羞')),
  '精确单条 self 命中仍是硬伤');
ok(!(stillBad.uncertain || []).some((u) => String(u.quote).includes('别光发害羞')),
  '确凿反证不降级为存疑');

console.log('— V. 存疑不落 provenance（不把拿不准写成确凿事实）—');
const ambProvDir = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-amb-prov-'));
const ambProv = typeof gate.recordDiaryProvenance === 'function'
  ? gate.recordDiaryProvenance('他说「今天天气不错，出去走走吧」，我记下了。', ambDay,
    { chatDayDir: ambDir, provenanceDir: ambProvDir })
  : { ok: true };
const ambProvFile = path.join(ambProvDir, `${ambDay}.jsonl`);
const ambProvLines = fs.existsSync(ambProvFile)
  ? fs.readFileSync(ambProvFile, 'utf8').split('\n').filter(Boolean) : [];
ok(ambProv.ok === true && ambProvLines.length === 0,
  '纯存疑引用不写 sidecar（无确凿事实可绑定）', `ok=${ambProv.ok} count=${ambProvLines.length}`);

console.log('— W. 拒写文案不拿存疑当证据 —');
const ambReject = typeof gate.formatWriteRejection === 'function'
  ? gate.formatWriteRejection(ambRes, ambDay, { chatDayDir: ambDir }) : '';
ok(!/今天天气不错/.test(ambReject), 'ambiguous 结果不生成误导性拒写文案', ambReject.slice(0, 220));

// 2026-12-27（coverage 棘轮）：这段原本一行没被测过 —— 两个导出函数都只是被 import、
// 没人调用。而它是审计 prompt 唯一读到的那段文字：格式化写错，审计看到的就是错的证据表。
console.log('— Y. 归属核对表格式化（审计 prompt 实际读的那段文字） —');
const fmt = typeof gate.formatAttributionReport === 'function' ? gate.formatAttributionReport : null;
const tbl = typeof gate.buildAttributionTable === 'function' ? gate.buildAttributionTable : null;
ok(typeof fmt === 'function', 'formatAttributionReport 已导出');
ok(fmt(null) === '（这一页没有引号引用，也没有可核对的转述，无需归属核对）',
  '空结果给「无需核对」而不是空串');
ok(fmt({ quoteCount: 0 }) === fmt(null), 'quoteCount 为 0 也算无需核对');

const fmtBad = fmt({
  ok: false,
  quoteCount: 2,
  checked: [{}, {}],
  paraphraseCount: 0,
  uncertain: [],
  issues: [{ kind: 'quote', claimed: '老大', quote: '别光发害羞', actual: '小吉', evidence: 'who=self' },
    { kind: 'paraphrase', claimed: '老大', quote: '待会修好', actual: '小吉', evidence: 'who=self' }],
});
ok(/抓到 2 处归属硬伤/.test(fmtBad), '硬伤数量写进抬头', fmtBad.slice(0, 60));
ok(/这引用写成「老大说：别光发害羞」/.test(fmtBad), '引用类错误按「引用」措辞');
ok(/这转述写成「老大说：待会修好」/.test(fmtBad), '转述类错误按「转述」措辞（不是引用）');
ok(/必须追加更正行/.test(fmtBad), '给出补救动作');

const fmtClean = fmt({ ok: true, quoteCount: 1, checked: [{}, {}, {}], paraphraseCount: 2, uncertain: [], issues: [] });
ok(/归属都对得上日档/.test(fmtClean) && /处（含 2 处无引号转述）/.test(fmtClean), '全对时写清处数与转述数', fmtClean.slice(0, 60));

const fmtUnc = fmt({ ok: true, quoteCount: 1, checked: [{}], paraphraseCount: 0, issues: [], uncertain: [{ quote: '今天天气不错', why: '日档里找不到' }] });
ok(/- 存疑（不判错，供你参考）：「今天天气不错」——日档里找不到。/.test(fmtUnc), '存疑项单独列且明确「不判错」');
// buildAttributionTable 是审计 prompt 的入口：必须与 format 同源（同文同判）
if (typeof tbl === 'function') {
  const tblNone = tbl('这一页没有引号引用。', '2026-12-05');
  ok(tblNone === fmt(null) || /无需归属核对/.test(tblNone),
    'buildAttributionTable 在无引用时给同一句「无需核对」');
} else { ok(false, 'buildAttributionTable 已导出'); }

console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
process.exitCode = fail ? 1 : 0;
