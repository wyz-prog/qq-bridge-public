// 矛盾失效（墓碑）与主动遗忘的判据（2026-12-12）。
// 对标：mem0 四操作里的 DELETE（新事实矛盾时写入期解决）、Zep 的 invalid_at 墓碑、
//       以及"删除必须按 id/过滤、无过滤不许全清"这条安全惯例。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { addExperience, recallExperiences, loadExperiences } from '../src/experience/experience-lib.js';
import { EXPERIENCE_DEFAULTS } from '../src/experience/experience-core.js';

let pass = 0; const fails = [];
const t = (name, fn) => { try { fn(); pass++; } catch (e) { fails.push([name, e.message]); } };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-super-'));

const base = (extra = {}) => ({
  scene: '私聊里消息发不出去，报 415',
  action: '检查 content-type 头有没有带',
  outcome: 'ok',
  evidence: '日志 415',
  source: { kind: 'self' },
  ...extra
});

t('同场景换了做法：老条打墓碑，新条正常入', () => {
  const d = tmp();
  const a = addExperience(d, base());
  const b = addExperience(d, base({ action: '重启桥接进程再试' }));
  assert.equal(a.ok && b.ok, true);
  const items = loadExperiences(d, EXPERIENCE_DEFAULTS).items;
  const old = items.find((i) => i.id === a.item.id);
  assert.ok(old.invalidAt, '老条应有 invalidAt');
  assert.equal(old.invalidReason, `superseded:${b.item.id}`);
});

t('墓碑条不再被注入，但在库里查得到', () => {
  const d = tmp();
  addExperience(d, base());
  addExperience(d, base({ action: '重启桥接进程再试' }));
  const hits = recallExperiences(d, '私聊消息发不出去 415', { ecfg: EXPERIENCE_DEFAULTS });
  assert.equal(hits.filter((h) => h.invalidReason).length, 0, '墓碑条不该被召回');
  assert.equal(loadExperiences(d, EXPERIENCE_DEFAULTS).items.length, 2, '两条都还在库里');
});

t('场景不同不互相打墓碑', () => {
  const d = tmp();
  const a = addExperience(d, base());
  addExperience(d, base({ scene: '群里图片发不出去', action: '换个图再发' }));
  const old = loadExperiences(d, EXPERIENCE_DEFAULTS).items.find((i) => i.id === a.item.id);
  assert.ok(!old.invalidAt);
});

t('做法相同走强化，不算矛盾', () => {
  const d = tmp();
  const a = addExperience(d, base());
  const b = addExperience(d, base({ evidence: '第二次同样报错' }));
  assert.equal(b.reinforced, true);
  const old = loadExperiences(d, EXPERIENCE_DEFAULTS).items.find((i) => i.id === a.item.id);
  assert.ok(!old.invalidAt, '强化不是矛盾');
});

t('老条被反复印证过（≥3 次）：不许被新条打墓碑（保守边界）', () => {
  const d = tmp();
  const a = addExperience(d, base());
  // 模拟被现实反复验证：reinforcedCount 抬到 3
  const st = loadExperiences(d, EXPERIENCE_DEFAULTS);
  st.items.find((i) => i.id === a.item.id).reinforcedCount = 3;
  fs.writeFileSync(path.join(d, 'experience', 'policy.json'), JSON.stringify({ items: st.items, updatedAt: Date.now() }));
  addExperience(d, base({ action: '重启桥接进程再试' }));
  const old = loadExperiences(d, EXPERIENCE_DEFAULTS).items.find((i) => i.id === a.item.id);
  assert.ok(!old.invalidAt, '印证过的老条不该被自动打墓碑');
});

t('新证据信任更低：不许打墓碑', () => {
  const d = tmp();
  const a = addExperience(d, base({ source: { kind: 'user' } }));
  addExperience(d, base({ action: '重启桥接进程再试', source: { kind: 'web' } }));
  const old = loadExperiences(d, EXPERIENCE_DEFAULTS).items.find((i) => i.id === a.item.id);
  assert.ok(!old.invalidAt, '低信任新证据不够格否掉高信任老条');
});

// ── 主动遗忘 CLI ──
const cli = (...args) => execFileSync(process.execPath, [path.join(process.cwd(), 'scripts', 'experience-forget.mjs'), ...args], { encoding: 'utf8' });

t('不给 --id/--scene 直接拒绝（不提供全清）', () => {
  const d = tmp();
  let code = 0; let out = '';
  try { cli('--state', d); } catch (e) { code = e.status; out = String(e.stderr || ''); }
  assert.equal(code, 2);
  assert.match(out, /必须给/);
});

t('默认只预览，不删', () => {
  const d = tmp();
  addExperience(d, base());
  const out = cli('--state', d, '--id', 'x');
  assert.match(out, /没有匹配|预览/);
  assert.equal(loadExperiences(d, EXPERIENCE_DEFAULTS).items.length, 1);
});

t('--yes 真删，并且先归档', () => {
  const d = tmp();
  const a = addExperience(d, base());
  const out = cli('--state', d, '--id', a.item.id.slice(0, 8), '--yes');
  assert.match(out, /已遗忘 1 条/);
  assert.equal(loadExperiences(d, EXPERIENCE_DEFAULTS).items.length, 0);
  const arc = fs.readFileSync(path.join(d, 'experience', 'archive.jsonl'), 'utf8').trim();
  assert.ok(arc.includes(a.item.id), '归档里要能查到');
});

t('--scene 按关键词删', () => {
  const d = tmp();
  addExperience(d, base());
  addExperience(d, base({ scene: '群里图片发不出去', action: '换个图再发' }));
  const out = cli('--state', d, '--scene', '图片', '--yes');
  assert.match(out, /已遗忘 1 条/);
  assert.equal(loadExperiences(d, EXPERIENCE_DEFAULTS).items.filter((i) => i.scene.includes('图片')).length, 0);
});

if (fails.length) {
  console.log(`\n✗ 矛盾失效/遗忘 ${pass} 通过 / ${fails.length} 失败`);
  for (const [n, m] of fails) console.log(`  ✗ ${n}\n    ${m}`);
  process.exit(1);
}
console.log(`\n✓ 矛盾失效/遗忘 ${pass} 通过 / 0 失败`);