#!/usr/bin/env node
/**
 * 归档再激活单测（2026-12-14 夜）
 * 钉四件事：
 *   ① 真复活：命中条目进 candidate、weight 0.4，账本落一行；
 *   ② 幂等：同一条已回库时不再复活，账本不涨；
 *   ③ 无关查询不触发（单 gram / 无关词一律不进）；
 *   ④ dryRun 只算不写：库与账本都不变。
 */
import fs from 'node:fs';
import path from 'node:path';
import { reviveFromArchive, revivalStats } from '../src/experience/experience-revive.js';
import { loadExperiences } from '../src/experience/experience-store.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`); }
};

const mk = (dir) => {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
  const rows = [
    { at: Date.now() - 86400000 * 20, reason: 'observe-expired', item: { id: 'ok1', scene: '钥匙丢了怎么找回来', action: '先回忆最后一次开门，再问同住的人', evidence: '那天钥匙真丢了', layer: 'observe', outcome: 'good' } },
    { at: Date.now() - 86400000 * 20, reason: 'observe-expired', item: { id: 'no2', scene: 'nasdaq 指数代码是多少', action: '报 SHCOMP 不是', evidence: '问行情', layer: 'observe', outcome: 'neutral' } }
  ];
  fs.writeFileSync(path.join(dir, 'experience', 'archive.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
};

const dA = path.resolve('tmp', `revive-a-${Date.now()}`);
const dB = path.resolve('tmp', `revive-b-${Date.now()}`);
mk(dA); mk(dB);

// ① 真复活
const q = '钥匙丢了怎么办';
const r1 = reviveFromArchive(dA, q, { ecfg: EXPERIENCE_DEFAULTS, at: Date.now() });
const items = loadExperiences(dA, EXPERIENCE_DEFAULTS).items;
const s1 = revivalStats(dA);
const back = items.find((i) => i.id === 'ok1');
ok('命中并复活 1 条', r1.ok && r1.revived.length === 1, JSON.stringify(r1.revived));
ok('复活后进 candidate / weight 0.4', !!back && back.layer === 'candidate' && Math.abs(back.weight - 0.4) < 1e-9, back ? `${back.layer}/${back.weight}` : '没进库');
ok('账本落一行', s1.n === 1 && s1.items === 1, JSON.stringify(s1));

// ② 幂等
const r2 = reviveFromArchive(dA, q, { ecfg: EXPERIENCE_DEFAULTS, at: Date.now() });
ok('已回库的不重复复活', r2.revived.length === 0 && revivalStats(dA).n === 1, `revived=${r2.revived.length} n=${revivalStats(dA).n}`);

// ③ 无关 / 单 gram 不触发
const r3 = reviveFromArchive(dA, '一直', { ecfg: EXPERIENCE_DEFAULTS, at: Date.now() });
ok('停用词单 gram 不触发', r3.revived.length === 0, `revived=${r3.revived.length}`);

// ④ dryRun 不写
const r4 = reviveFromArchive(dB, q, { ecfg: EXPERIENCE_DEFAULTS, at: Date.now(), dryRun: true });
const itemsB = loadExperiences(dB, EXPERIENCE_DEFAULTS).items;
ok('dryRun 只算不写', r4.revived.length === 1 && itemsB.length === 0 && revivalStats(dB).n === 0, `revived=${r4.revived.length} items=${itemsB.length}`);

fs.rmSync(dA, { recursive: true, force: true });
fs.rmSync(dB, { recursive: true, force: true });
console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
