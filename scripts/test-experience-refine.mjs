// A（写入语义去重）+ B（精炼合并/快照回滚）的行为级测试。
// 全部在临时目录里跑，不碰真实 state/experience。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveExperienceConfig,
  addExperience,
  refineExperiences,
  listRefineBackups,
  rollbackRefine,
  loadExperiences
} from '../src/experience/experience-lib.js';

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log('  \u2713', msg); } else { fail++; console.log('  \u2717', msg); } };

const ecfg = resolveExperienceConfig({});
console.log('dedupSimilarity =', ecfg.dedupSimilarity, '| refineSimilarity =', ecfg.refineSimilarity);

// ── A：写入语义去重 ─────────────────────────────────────────
console.log('\n[A] 写入语义去重');
const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-a-'));
fs.mkdirSync(path.join(dirA, 'experience'), { recursive: true });

const r1 = addExperience(dirA, { scene: '群聊引用消息要填 messageId', action: '照抄快照里的 messageId 别自己加负号', outcome: 'good', evidence: '引用错了' }, { ecfg });
ok(r1.ok && !r1.deduped, '第一条正常新增');

const longEv = '快照里 messageId 有正有负，负号也是快照给的，照抄即可';
const r2 = addExperience(dirA, { scene: '群聊引用消息要填 messageId', action: '照抄快照里的 messageId 不要自己加负号', outcome: 'good', evidence: longEv }, { ecfg });
ok(r2.ok && r2.deduped === true && r2.reinforced === true, '第二条语义相近(outcome 同) → 判为同一条, deduped');
ok(loadExperiences(dirA, ecfg).items.length === 1, '去重后库里仍只有 1 条');
ok(loadExperiences(dirA, ecfg).items[0].evidence === longEv, 'evidence 取更长的那条（保留信息量更大的证据）');

// 与 r1 高度相似（只差「别/不要」），但 outcome 相反 → 必须新增、绝不能被合并/改写结论。
const r3 = addExperience(dirA, { scene: '群聊引用消息要填 messageId', action: '照抄快照里的 messageId 不要自己加负号', outcome: 'bad' }, { ecfg });
ok(r3.ok && !r3.deduped, 'outcome 相反的相近条目 → 没有走 dedup');
ok(loadExperiences(dirA, ecfg).items.length === 2, 'outcome 相反 → 新增为第 2 条（结论不同的教训不合并）');

// ── B：精炼合并 + 快照回滚 ─────────────────────────────────
console.log('\n[B] 精炼合并 + 快照回滚');
const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-b-'));
fs.mkdirSync(path.join(dirB, 'experience'), { recursive: true });
const seed = [
  { id: 'a1', scene: '群聊引用消息', action: '照抄 messageId 别加负号', outcome: 'good', evidence: '群里引用错了', tags: ['qq'], weight: 0.7, hitCount: 5, createdAt: 1, lastUsedAt: 1 },
  { id: 'a2', scene: '群聊引用某条消息', action: '填 replyToMessageId 照抄 messageId', outcome: 'good', evidence: '', tags: [], weight: 0.6, hitCount: 3, createdAt: 2, lastUsedAt: 2 },
  { id: 'a3', scene: 'QQ群聊里引用消息', action: 'replyToMessageId 直接复制 messageId', outcome: 'good', evidence: '', tags: ['引用'], weight: 0.5, hitCount: 2, createdAt: 3, lastUsedAt: 3 },
  { id: 'b1', scene: '换头像', action: '用 qq_set_avatar 喂本地图片路径', outcome: 'good', evidence: '走通了', tags: ['头像'], weight: 0.8, hitCount: 10, createdAt: 4, lastUsedAt: 4 }
];
fs.writeFileSync(path.join(dirB, 'experience', 'policy.json'), JSON.stringify({ version: 1, updatedAt: 0, items: seed }, null, 2));

const dry = refineExperiences(dirB, { ecfg, dryRun: true });
ok(dry.ok && dry.dryRun === true, 'dryRun 返回 ok');
ok(dry.before === 4, `dryRun 前 4 条（实际 ${dry.before}）`);
ok(dry.mergedClusters >= 1, `dryRun 识别到 >=1 个可合并簇（实际 ${dry.mergedClusters}）`);
ok(loadExperiences(dirB, ecfg).items.length === 4, 'dryRun 不落盘，库仍 4 条');

ok(listRefineBackups(dirB).length === 0, '真精炼前没有备份');

const real = refineExperiences(dirB, { ecfg });
ok(real.ok && real.dryRun === false, '真精炼返回 ok');
ok(real.before === 4 && real.after === 2, `精炼后 4→2 条（实际 ${real.before}→${real.after}）`);
const afterItems = loadExperiences(dirB, ecfg).items;
ok(afterItems.length === 2, '库里剩 2 条');
ok(afterItems.some((i) => i.id === 'b1'), '不相关的 b1 原样保留');
const merged = afterItems.find((i) => i.id !== 'b1');
ok(merged && merged.hitCount === 10, `合并条 hitCount 求和 = 10（实际 ${merged?.hitCount}）`);
ok(merged && merged.weight === 0.7, '合并条 weight 取簇内最高 0.7');
ok(merged && Array.isArray(merged.refinedFrom) && merged.refinedFrom.length === 3, '合并条记录了来源 3 条（refinedFrom）');

const backups = listRefineBackups(dirB);
ok(backups.length === 1 && backups[0].total === 4, `生成 1 个备份且含原 4 条（实际 ${backups.length}，total=${backups[0]?.total}）`);

const bad = rollbackRefine(dirB, '../policy.json', { ecfg });
ok(!bad.ok, '非法备份名（路径穿越）被拒');

const rb = rollbackRefine(dirB, backups[0].name, { ecfg });
ok(rb.ok && rb.total === 4, `回滚成功恢复 4 条（实际 ${rb.total}）`);
ok(loadExperiences(dirB, ecfg).items.length === 4, '回滚后库里确实是 4 条');
ok(listRefineBackups(dirB).length === 2, '回滚时生成了安全快照（共 2 个备份）');

// 清理临时目录
for (const d of [dirA, dirB]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ } }

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
