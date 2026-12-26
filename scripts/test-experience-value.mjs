// 2026-12-04 自主记忆四补丁（价值分/按价值淘汰/超限精炼/存疑审计）行为级测试。
// 全部在临时目录跑，不碰真实 state/experience。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveExperienceConfig,
  scoreImportance,
  addExperience,
  loadExperiences,
  decayExperiences,
  auditGrounding,
  auditGroundingSemantic,
  listRefineBackups
} from '../src/experience/experience-lib.js';

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log('  \u2713', msg); } else { fail++; console.log('  \u2717', msg); } };
const ecfg = resolveExperienceConfig({});
const now = Date.now();

// ── A：价值分四信号 ────────────────────────────────────────
console.log('\n[A] 价值分四信号');
const bare = scoreImportance({ outcome: 'neutral', evidence: '', hitCount: 0, lastUsedAt: now }, { at: now });
const withEv = scoreImportance({ outcome: 'good', evidence: '群里那句原话我记着，照着答就行，确实管用', hitCount: 0, lastUsedAt: now }, { at: now });
const verified = scoreImportance({ outcome: 'good', evidence: '群里那句原话我记着，照着答就行，确实管用', hitCount: 6, reinforcedCount: 2, lastUsedAt: now }, { at: now });
const stale = scoreImportance({ outcome: 'good', evidence: '群里那句原话我记着，照着答就行，确实管用', hitCount: 6, reinforcedCount: 2, lastUsedAt: now - 40 * 86400000 }, { at: now });
ok(bare >= 0 && bare < 0.4, `空壳条目分低（${bare}）`);
ok(withEv > bare, `有证据+明确结论分更高（${withEv} > ${bare}）`);
ok(verified > withEv, `被反复验证分更高（${verified} > ${withEv}）`);
ok(stale < verified, `40 天没用分衰减（${stale} < ${verified}）`);
ok(scoreImportance(null, { at: now }) === 0, '空条目分 0，不抛错');

// ── B：按价值淘汰 ─────────────────────────────────────────
console.log('\n[B] 按价值淘汰（不是按插入顺序）');
const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-val-b-'));
fs.mkdirSync(path.join(dirB, 'experience'), { recursive: true });
// 小容量配置：maxItems=3，floor 也设 3（避开地板抬高导致淘汰数不对）
const smallCfg = { ...ecfg, maxItems: 3, minItemsFloor: 3, maxItemsHardCap: 10, refineOnOverflow: false };
const b1 = addExperience(dirB, { scene: '高价值场景甲', action: '照原话答', outcome: 'good', evidence: '这是真实原话证据一，很长很长够四十字以上的信息量撑住这条经验', tags: ['a'] }, { ecfg: smallCfg, at: now - 5000 });
const b2 = addExperience(dirB, { scene: '低价值场景乙', action: '嗯', outcome: 'neutral', evidence: '' }, { ecfg: smallCfg, at: now - 4000 });
const b3 = addExperience(dirB, { scene: '中价值场景丙', action: '试了下', outcome: 'bad', evidence: '短证据' }, { ecfg: smallCfg, at: now - 3000 });
const b4 = addExperience(dirB, { scene: '高价值场景丁', action: '又验证一次', outcome: 'good', evidence: '又一条真实原话证据二，字很多信息量足，能撑住价值分不让被淘汰', tags: ['b'] }, { ecfg: smallCfg, at: now - 2000 });
const itemsB = loadExperiences(dirB, smallCfg).items;
ok(b1.ok && b2.ok && b3.ok && b4.ok, '四条都写入成功');
ok(itemsB.length === 3, `超限后剩 3 条（实际 ${itemsB.length}）`);
ok(!itemsB.some((i) => i.id === b2.item.id), '低价值「嗯」被淘汰（不是因为最早，是因为分最低）');
ok(itemsB.some((i) => i.id === b1.item.id), '高价值甲留下');
ok(itemsB.some((i) => i.id === b4.item.id), '高价值丁（最新）留下');
ok(itemsB.every((i) => Number.isFinite(i.importance)), '留下来的每条都带 importance 字段');

// 历史里能查到淘汰理由
const hist = fs.readFileSync(path.join(dirB, 'experience', 'history.jsonl'), 'utf8');
ok(hist.includes('evict-by-value'), '淘汰写进历史审计（evict-by-value）');

// ── C：超限先精炼、带备份回滚 ──────────────────────────────
console.log('\n[C] 超限先精炼（纯本地，带备份）');
const dirC = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-val-c-'));
fs.mkdirSync(path.join(dirC, 'experience'), { recursive: true });
const refineCfg = { ...ecfg, maxItems: 2, minItemsFloor: 2, maxItemsHardCap: 10 };
// 直接预置 3 条：两条相近但未合并（写入时若太像会被 dedup 先合掉，所以走预置），一条无关。
// 这样下一次 addExperience 超限 → 先触发 refine（0.55 阈值），不会先被 dedup 吃掉。
const seedC = [
  { id: 'c1', scene: '群聊引用消息', action: '照抄 messageId 别加负号', outcome: 'good', evidence: '快照里的负号照抄就行', tags: [], weight: 0.7, hitCount: 5, createdAt: now - 3000, lastUsedAt: now - 3000 },
  { id: 'c2', scene: '群聊引用某条消息', action: '填 replyToMessageId 照抄 messageId', outcome: 'good', evidence: '', tags: [], weight: 0.6, hitCount: 3, createdAt: now - 2000, lastUsedAt: now - 2000 },
  { id: 'c3', scene: '换头像', action: '用本地图片路径喂工具', outcome: 'good', evidence: '走通了', tags: [], weight: 0.8, hitCount: 10, createdAt: now - 1000, lastUsedAt: now - 1000 }
];
fs.writeFileSync(path.join(dirC, 'experience', 'policy.json'), JSON.stringify({ version: 1, updatedAt: 0, items: seedC }, null, 2));
const cNew = addExperience(dirC, { scene: '完全无关的新场景测试', action: '做了件不搭边的事', outcome: 'neutral', evidence: '新证据' }, { ecfg: refineCfg, at: now });
const itemsC = loadExperiences(dirC, refineCfg).items;
ok(cNew.ok, '超限写入成功（没抛错）');
ok(itemsC.length === 2, `超限 4→2 条（实际 ${itemsC.length}）`);
ok(itemsC.some((i) => i.id === 'c3'), '无关的换头像经验保留（价值高）');
ok(itemsC.some((i) => Array.isArray(i.refinedFrom)), '合并条带 refinedFrom（来源可追）');
ok(listRefineBackups(dirC).length >= 1, '精炼前生成了备份（可回滚）');

// ── D：存疑审计（只标不删）────────────────────────────────────
console.log('\n[D] 存疑审计（只标 suspect，不删条目）');
const dirD = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-val-d-'));
fs.mkdirSync(path.join(dirD, 'experience'), { recursive: true });
const d1 = addExperience(dirD, { scene: '被问是不是AI', action: '说实话', outcome: 'good', evidence: '群友问我是不是AI，我说我是小吉', tags: ['身份'] }, { ecfg, at: now - 1000 });
const d2 = addExperience(dirD, { scene: '被夸时的回应', action: '说谢谢', outcome: 'neutral', evidence: '老大说今天做得不错，我说谢谢老大', tags: ['回应'] }, { ecfg, at: now - 900 });
const beforeD = loadExperiences(dirD, ecfg).items.length;
// 覆盖 d1 的原话（"群友问我是不是AI，我说我是小吉"），不覆盖 d2（被夸时的回应）
const transcript = '群友问我是不是AI，我说我是小吉。老大今天说别的。';
const audit = auditGrounding(dirD, transcript, { ecfg, at: now });
ok(audit.ok && audit.checked === 2, `审计了 2 条（实际 ${audit.checked}）`);
ok(audit.suspects.length === 1 && audit.suspects[0].id === d2.item.id, `只有对不上的 d2 被标 suspect（实际 ${audit.suspects.map((s) => s.id).join(',')}）`);
ok(loadExperiences(dirD, ecfg).items.length === beforeD, '审计后条目数不变（没删任何东西）');
const susFile = path.join(dirD, 'experience', 'suspect.jsonl');
ok(fs.existsSync(susFile) && fs.readFileSync(susFile, 'utf8').includes('evidence-not-in-recent-transcript'), 'suspect 写进审计文件');
// 空 transcript：不误标
const auditEmpty = auditGrounding(dirD, '', { ecfg, at: now });
ok(auditEmpty.suspects.length === 0, '空 transcript 不误标任何条目');

// ── 边界：命中刷新价值分 ────────────────────────────────────
console.log('\n[边界] decay 命中刷新价值分');
const dirE = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-val-e-'));
fs.mkdirSync(path.join(dirE, 'experience'), { recursive: true });
const e1 = addExperience(dirE, { scene: '场景戊', action: '做了', outcome: 'good', evidence: '原话证据信息量足够长长长长长长长长长' }, { ecfg, at: now - 10000 });
const impBefore = loadExperiences(dirE, ecfg).items[0].importance;
decayExperiences(dirE, [e1.item.id], { ecfg, at: now });
const afterHit = loadExperiences(dirE, ecfg).items[0];
ok(afterHit.hitCount === 1, '命中一次 hitCount=1');
ok(afterHit.importance > impBefore, `命中后价值分上升（${impBefore}→${afterHit.importance}）`);

// ── E：语义库自动审计（D+）───────────────────────────────────
console.log('\n[E] 语义库自动审计（语义向量 + 双低判据 + 降级）');
const dirF = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-val-f-'));
fs.mkdirSync(path.join(dirF, 'experience'), { recursive: true });
const f1 = addExperience(dirF, { scene: '晨跑习惯', action: '早上陪她跑', outcome: 'good', evidence: '我有晨跑习惯', tags: ['运动'] }, { ecfg, at: now - 1000 });
const f2 = addExperience(dirF, { scene: '被夸回应', action: '说谢谢', outcome: 'neutral', evidence: '老大说今天做得不错，我说谢谢老大', tags: ['回应'] }, { ecfg, at: now - 900 });
const beforeF = loadExperiences(dirF, ecfg).items.length;
// 假语义库：三类正交向量，注入避免真网络调用（晨跑 / 身份 / 其它）
const vec = (t) => /晨跑|跑步|早上训练|一身汗|出汗/.test(t) ? [1, 0, 0] : /是不是AI|我是小吉|身份/.test(t) ? [0, 1, 0] : [0, 0, 1];
const fakeEmbed = async ({ input }) => ({ vectors: input.map(vec), usage: { total_tokens: input.length } });
const semAudit = await auditGroundingSemantic(dirF, '早上跑步去了，出了一身汗。', { ecfg, at: now, embedder: fakeEmbed });
ok(semAudit.ok && semAudit.method === 'semantic', '走语义库通道');
ok(semAudit.checked === 2, `审计 2 条（实际 ${semAudit.checked}）`);
const semById = new Map(semAudit.results.map((r) => [r.id, r]));
const r1 = semById.get(f1.item.id);
const r2 = semById.get(f2.item.id);
ok(r1.semanticSim > 0.9 && r1.covered < 0.35, `同义改写：语义高(${r1.semanticSim})但字面低(${r1.covered})`);
ok(!r1.suspect, '语义对上 → 不误标（字面 bigram 本来抓不到）');
ok(r2.semanticSim === 0 && r2.suspect, '语义和字面都低 → 标 suspect');
ok(loadExperiences(dirF, ecfg).items.length === beforeF, '语义审计后条目数不变（只标不删）');
const susF = path.join(dirF, 'experience', 'suspect.jsonl');
ok(fs.existsSync(susF) && fs.readFileSync(susF, 'utf8').includes('semantic-and-lexical-not-grounded'), 'suspect 流水记录语义判据');
const degraded = await auditGroundingSemantic(dirF, '早上跑步去了。', { ecfg, at: now, embedder: async () => null });
ok(degraded.degraded && degraded.method === 'lexical-fallback', '语义库不可用 → 降级字面口径');
const emptySem = await auditGroundingSemantic(dirF, '', { ecfg, at: now, embedder: fakeEmbed });
ok(emptySem.suspects.length === 0 && emptySem.note === 'no-transcript', '空对话不误标');
// 分批：百炼单次硬顶 10 条，实测 17 条输入应切 3 批且每批 ≤8
const batchCalls = [];
const batchEmbed = async ({ input }) => { batchCalls.push(input.length); return { vectors: input.map(vec), usage: {} }; };
const longTx = '早上跑步去了。今天天气不错。群里聊别的。老大说晚安。飞吻三连。利息算账。明天对账。豆浆账。早餐报到。尾巴预约。标签揭盖。禁词表。照镜子。贴贴表情。';
await auditGroundingSemantic(dirF, longTx, { ecfg, at: now, embedder: batchEmbed, options: { batchSize: 8 } });
ok(batchCalls.length >= 2 && batchCalls.every((n) => n <= 8), `分批调用每批≤8（${batchCalls.join(',')}）`);

for (const d of [dirB, dirC, dirD, dirE, dirF]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
