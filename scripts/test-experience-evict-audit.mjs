// 淘汰质量审计口径直测（2026-12-27）—— node --test scripts/test-experience-evict-audit.mjs
//
// 为什么补：原判据把「hit≥3 或 importance≥0.7」合在一起算高价值误删，
// 实测 7/98 全是 hit=0、imp 恰好 0.7 的从没用过的条，报警等于误报。
// 现在拆两笔：真误删只认 hit≥3，仅 importance 的单列 impOnly（只记录不报警）。
// 这里从临时 archive.jsonl 造数据，把两笔的边界钉住；不碰真实 state。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const SCRIPT = path.join(HERE, 'experience-evict-audit.mjs');
const DAY = 86_400_000;
const now = Date.now();

function run(rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evict-audit-'));
  // 审查 dbd2c19（低）：临时目录用 try/finally 收尾，断言抛错也不会把 mkdtemp 目录留在 %TEMP%。
  try {
    fs.mkdirSync(path.join(dir, 'experience'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'experience', 'archive.jsonl'),
      rows.map((r) => JSON.stringify(r)).join('\n') + '\n',
      'utf8'
    );
    const r = spawnSync(process.execPath, [SCRIPT, `--state=${dir}`, '--json'], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const item = (over = {}) => ({ scene: '某现场', layer: 'observe', hitCount: 0, importance: 0.3, createdAt: now - 3 * DAY, ...over });

test('仅 importance≥0.7 且 hit=0 的淘汰进 impOnly，不算误删、不报警', () => {
  const out = run([
    { at: now, reason: 'observe-expired', item: item({ importance: 0.7 }) },
    { at: now, reason: 'observe-expired', item: item({ hitCount: 0 }) },
  ]);
  assert.equal(out.realEvicted, 2);
  assert.equal(out.highValue, 0);
  assert.equal(out.misdeleteRate, 0);
  assert.equal(out.impOnlyHighValue, 1);
  assert.ok(out.verdict.some((v) => v.level === 'ok' && /高价值误删/.test(v.msg)));
  assert.ok(out.verdict.some((v) => v.level === 'info' && /仅记录/.test(v.msg)));
});

test('hit≥3 的淘汰才算真误删，超过 5% 报警', () => {
  const out = run([
    { at: now, reason: 'gc', item: item({ hitCount: 5 }) },
    { at: now, reason: 'gc', item: item({ hitCount: 0 }) },
  ]);
  assert.equal(out.highValue, 1);
  assert.equal(out.misdeleteRate, 0.5);
  assert.equal(out.impOnlyHighValue, 0);
  assert.ok(out.verdict.some((v) => v.level === 'warn'));
});

test('只看 importance 的桶必须 hit===0：用过 1~2 次的不许被说成「从没被用过」', () => {
  const out = run([
    { at: now, reason: 'observe-expired', item: item({ hitCount: 1, importance: 0.8 }) },
    { at: now, reason: 'observe-expired', item: item({ hitCount: 0, importance: 0.8 }) },
  ]);
  assert.equal(out.impOnlyHighValue, 1, '只有 hit=0 的那条进 impOnly');
  assert.equal(out.highValue, 0, 'hit<3 不算真误删');
});

test('晋升/合并的条不计入真淘汰，也不算误删', () => {
  const out = run([{ at: now, reason: 'observe-merged', item: item({ hitCount: 9 }) }]);
  assert.equal(out.realEvicted, 0);
  assert.equal(out.highValue, 0);
  assert.equal(out.promotedHighValue, 1);
});
