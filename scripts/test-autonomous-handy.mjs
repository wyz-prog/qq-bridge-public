// 小吉「顺手小修」判据测试（2026-12-14）
// 全部在临时目录造假数据，绝不碰真实 state / playground。
// 自带 assert、跑完打印 ok/fail 计数、有失败退出码非 0。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  classifyBug,
  composeOffer,
  shouldOffer,
  planSmallFix,
  DEFAULT_MIN_GAP_MS
} from '../src/autonomous/autonomous-handy-lib.js';

let okCount = 0;
let failCount = 0;
function check(name, fn) {
  try {
    fn();
    okCount += 1;
    console.log(`ok   - ${name}`);
  } catch (e) {
    failCount += 1;
    console.log(`FAIL - ${name}\n       ${e.message}`);
  }
}

const dirs = [];
function makeRoot(tag) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `handy-${tag}-`));
  dirs.push(d);
  return d;
}
process.on('exit', () => {
  for (const d of dirs) {
    try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 清不掉不影响判据 */ }
  }
  console.log(`\n${okCount} ok / ${failCount} fail`);
  process.exitCode = failCount ? 1 : 0;
});

const T0 = Date.parse('2026-12-14T20:00:00+08:00');

// ---------- classifyBug：五类识别 ----------
check('path-missing：ENOENT + doubal 笔误识别为 path-missing', () => {
  const b = classifyBug({ text: "ENOENT: no such file 'D:/data/doubal/config.json'", source: 'logs/a.log' });
  assert.equal(b.kind, 'path-missing');
  assert.equal(b.fixable, true);
  assert.equal(b.hints[0].bad, 'doubal');
  assert.equal(b.hints[0].fix, 'doubao');
});

check('path-missing：乱码路径不像笔误 → fixable false', () => {
  const b = classifyBug({ text: 'ENOENT: no such file xqzvk/pls.md', source: 'logs/a.log' });
  assert.equal(b.kind, 'path-missing');
  assert.equal(b.fixable, false);
  assert.equal(b.hints.length, 0);
});

check('unknown-key：Unknown option 识别为 unknown-key 且 fixable', () => {
  const b = classifyBug({ text: "Unknown option 'extraFlag'", source: 'logs/b.log' });
  assert.equal(b.kind, 'unknown-key');
  assert.equal(b.fixable, true);
  assert.equal(b.target, 'extraFlag');
});

check('unknown-key：中文「未识别字段」也识别', () => {
  const b = classifyBug({ text: '未识别字段：fooBar', source: 'logs/b.log' });
  assert.equal(b.kind, 'unknown-key');
  assert.equal(b.fixable, true);
  assert.equal(b.target, 'fooBar');
});

check('syntax：SyntaxError / Unexpected token → fixable false', () => {
  const b = classifyBug({ text: 'SyntaxError: Unexpected token } in JSON', source: 'logs/c.log' });
  assert.equal(b.kind, 'syntax');
  assert.equal(b.fixable, false);
});

check('test-red：FAIL 行识别为 test-red 且 fixable false', () => {
  const b = classifyBug({ text: 'FAIL ｜ 断言失败 expected 3 to equal 4', source: 'logs/d.log' });
  assert.equal(b.kind, 'test-red');
  assert.equal(b.fixable, false);
});

check('test-red：✖ 符号识别为 test-red', () => {
  const b = classifyBug({ text: '✖ should have returned 2', source: 'logs/d.log' });
  assert.equal(b.kind, 'test-red');
  assert.equal(b.fixable, false);
});

check('unknown：普通闲聊归 unknown 且 fixable false', () => {
  const b = classifyBug({ text: '今天机房温度挺正常的', source: 'logs/e.log' });
  assert.equal(b.kind, 'unknown');
  assert.equal(b.fixable, false);
});

// ---------- 坏输入不抛错 ----------
check('坏输入 null 不抛错，降级 unknown', () => {
  const b = classifyBug(null);
  assert.equal(b.kind, 'unknown');
  assert.equal(b.fixable, false);
});

check('坏输入 text 是数字不抛错', () => {
  const b = classifyBug({ text: 12345 });
  assert.equal(b.kind, 'unknown');
});

check('坏输入空串不抛错', () => {
  const b = classifyBug({ text: '' });
  assert.equal(b.kind, 'unknown');
  assert.equal(b.fixable, false);
});

check('坏输入 undefined 整参不抛错', () => {
  const b = classifyBug(undefined);
  assert.equal(b.kind, 'unknown');
});

// ---------- planSmallFix：白名单内外 ----------
check('白名单内 playground 路径 → allowed true', () => {
  const bug = classifyBug({ text: "ENOENT: no such file 'state/autonomous/playground/notee.md'" });
  const p = planSmallFix({ bug });
  assert.equal(p.allowed, true);
  assert.equal(p.target, 'state/autonomous/playground/notee.md');
  assert.match(p.draft, /notee/);
});

check('白名单内 handy 路径 → allowed true', () => {
  const bug = classifyBug({ text: "ENOENT: no such file 'state/autonomous/handy/notee.md'" });
  const p = planSmallFix({ bug });
  assert.equal(p.allowed, true);
});

check('白名单外 src/ 路径 → allowed false，draft 要点头', () => {
  const bug = classifyBug({ text: "ENOENT: no such file 'src/autonomous/autonomous-handy-lib.jsx'" });
  const p = planSmallFix({ bug });
  assert.equal(p.allowed, false);
  assert.match(p.draft, /得你点头我才动/);
});

check('unknown-key 是配置键 → allowed false', () => {
  const bug = classifyBug({ text: "Unknown option 'extraField'" });
  const p = planSmallFix({ bug });
  assert.equal(p.allowed, false);
  assert.match(p.draft, /extraField/);
});

check('非 fixable 的 bug 就算在白名单内也 allowed false', () => {
  const bug = classifyBug({ text: 'SyntaxError: Unexpected token in state/autonomous/playground/x.js' });
  const p = planSmallFix({ bug });
  assert.equal(p.allowed, false);
});

check('默认白名单挡掉 state/autonomous/other/', () => {
  const bug = classifyBug({ text: "ENOENT: no such file 'state/autonomous/other/notee.md'" });
  const p = planSmallFix({ bug });
  assert.equal(p.allowed, false);
});

// ---------- shouldOffer：一天一条节流 ----------
check('没有历史发问 → 放行', () => {
  assert.equal(shouldOffer({ lastOfferAt: null, at: T0 }), true);
});

check('距上次 5 小时（<20h）→ 不放行', () => {
  assert.equal(shouldOffer({ lastOfferAt: T0, at: T0 + 5 * 3600_000 }), false);
});

check('距上次 20 小时+1 分 → 放行', () => {
  assert.equal(shouldOffer({ lastOfferAt: T0, at: T0 + DEFAULT_MIN_GAP_MS + 60_000 }), true);
});

check('自定义 minGapMs 生效（1 分钟即可）', () => {
  assert.equal(shouldOffer({ lastOfferAt: T0, at: T0 + 120_000, minGapMs: 60_000 }), true);
});

check('坏时间戳不抛错：无历史按放行', () => {
  assert.equal(shouldOffer({ lastOfferAt: 'bogus', at: T0 }), true);
});

// ---------- composeOffer：文案 ----------
check('空 bugs → 空串，不硬找话说', () => {
  assert.equal(composeOffer({ bugs: [], at: T0 }), '');
});

check('offer 文案 ≤60 字', () => {
  const bug = classifyBug({ text: "ENOENT: no such file 'state/autonomous/playground/notee.md'" });
  const text = composeOffer({ bugs: [bug], at: T0, presence: 'logs' });
  assert.ok(text.length <= 60, `长度 ${text.length}：${text}`);
});

check('offer 文案不带「作为AI」', () => {
  const bug = classifyBug({ text: "ENOENT: no such file 'state/autonomous/playground/notee.md'" });
  const text = composeOffer({ bugs: [bug], at: T0, presence: 'logs' });
  assert.ok(!text.includes('作为AI'));
});

check('offer 文案第一人称（带「我」）', () => {
  const bug = classifyBug({ text: "ENOENT: no such file 'state/autonomous/playground/notee.md'" });
  const text = composeOffer({ bugs: [bug], at: T0, presence: 'logs' });
  assert.ok(text.includes('我'));
});

check('offer 文案不用敬语（无 您 / 请）', () => {
  const bug = classifyBug({ text: "ENOENT: no such file 'state/autonomous/playground/notee.md'" });
  const text = composeOffer({ bugs: [bug], at: T0, presence: 'logs' });
  assert.ok(!text.includes('您') && !text.includes('请'));
});

check('多个 bug 只报最确定的一条（path-missing 压过 unknown-key）', () => {
  const a = classifyBug({ text: "ENOENT: no such file 'state/autonomous/playground/notee.md'" });
  const b = classifyBug({ text: "Unknown option 'extraFlag'" });
  const text = composeOffer({ bugs: [b, a], at: T0, presence: 'logs' });
  assert.ok(text.includes('notee'));
  assert.ok(!text.includes('extraFlag'));
});

check('unknown-key 模板文案', () => {
  const b = classifyBug({ text: "Unknown option 'extraFlag'" });
  const text = composeOffer({ bugs: [b], at: T0, presence: 'audit' });
  assert.ok(text.includes('extraFlag'));
  assert.ok(text.includes('清掉'));
});

check('全是非 fixable 的 bug → 空串不问', () => {
  const b = classifyBug({ text: 'FAIL ｜ 断言失败' });
  const s = classifyBug({ text: 'SyntaxError: Unexpected token' });
  assert.equal(composeOffer({ bugs: [b, s], at: T0 }), '');
});

// ---------- permission：写不进，修不了但该开口 ----------
check('permission：EPERM 识别为 permission，fixable=false 且 offerable=true', () => {
  const b = classifyBug({
    text: "EPERM: operation not permitted, open '/home/user\\DSH-Playground\\draw-1.png'",
    action: 'draw'
  });
  assert.equal(b.kind, 'permission');
  assert.equal(b.fixable, false);
  assert.equal(b.offerable, true);
  assert.equal(b.hints[0].err, 'EPERM');
});

check('permission：EACCES 写法也识别', () => {
  const b = classifyBug({ text: 'EACCES: permission denied, open D:/data/x.txt', action: 'write' });
  assert.equal(b.kind, 'permission');
  assert.equal(b.fixable, false);
  assert.equal(b.offerable, true);
});

check('permission：Access is denied 写法也识别', () => {
  const b = classifyBug({ text: 'Access is denied: cannot write C:\\Public\\out.png', action: 'draw' });
  assert.equal(b.kind, 'permission');
  assert.equal(b.offerable, true);
});

check('permission：中文「拒绝访问」也识别', () => {
  const b = classifyBug({ text: '拒绝访问 /home/user\\DSH-Playground', action: 'draw' });
  assert.equal(b.kind, 'permission');
  assert.equal(b.offerable, true);
});

check('composeOffer：permission 走求助口吻（要写权限），≤60 字、无「作为AI」', () => {
  const b = classifyBug({
    text: "EPERM: operation not permitted, open '/home/user\\DSH-Playground\\draw-1.png'",
    action: 'draw'
  });
  const text = composeOffer({ bugs: [b], at: T0, presence: 'audit' });
  assert.ok(text.length <= 60, `长度 ${text.length}：${text}`);
  assert.ok(text.includes('画画'));
  assert.ok(text.includes('写权限'));
  assert.ok(text.includes('EPERM'));
  assert.ok(text.includes('我'));
  assert.ok(!text.includes('作为AI'));
  assert.ok(!text.includes('您') && !text.includes('请'));
});

check('composeOffer：test-red 沉默，permission 会开口（混合时挑 permission）', () => {
  const red = classifyBug({ text: 'FAIL ｜ 断言失败 expected 3 to equal 4' });
  const perm = classifyBug({
    text: "EPERM: operation not permitted, open '/home/user\\DSH-Playground\\draw-1.png'",
    action: 'draw'
  });
  const text = composeOffer({ bugs: [red, perm], at: T0 });
  assert.ok(text.includes('写权限'));
});

check('planSmallFix：permission 不允许动手，draft 点明是写权限的事', () => {
  const b = classifyBug({
    text: "EPERM: operation not permitted, open '/home/user\\DSH-Playground\\draw-1.png'",
    action: 'draw'
  });
  const p = planSmallFix({ bug: b });
  assert.equal(p.allowed, false);
  assert.match(p.draft, /写权限/);
});

// ---------- CLI：日志缺失退 0；--offer 留痕 ----------
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'handy-scan.mjs');

check('CLI：logs 目录缺失时 --dry 退出码 0 并打印跳过提示', () => {
  const root = makeRoot('nologs');
  const r = spawnSync(process.execPath, [SCRIPT, '--dry'], {
    env: { ...process.env, HANDY_ROOT: root },
    encoding: 'utf8'
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  assert.match(r.stdout, /logs 目录不存在|没扫到像样的小毛病/);
});

check('CLI：--offer 在临时根里写下 offer.json、留痕一行、白名单内出 patch 草稿', () => {
  const root = makeRoot('offer');
  fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'logs', 'playground-test.log'),
    "2026-12-14T20:00:00Z ENOENT: no such file 'state/autonomous/playground/notee.md'\n"
  );
  const r = spawnSync(process.execPath, [SCRIPT, '--offer'], {
    env: { ...process.env, HANDY_ROOT: root },
    encoding: 'utf8'
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);

  const offerPath = path.join(root, 'state', 'autonomous', 'handy-offer.json');
  assert.ok(fs.existsSync(offerPath), 'offer.json 应存在');
  const offer = JSON.parse(fs.readFileSync(offerPath, 'utf8'));
  assert.ok(offer.text.includes('notee'));
  assert.equal(offer.bug.kind, 'path-missing');

  const ledger = fs.readFileSync(path.join(root, 'state', 'autonomous', 'handy.jsonl'), 'utf8').trim().split('\n');
  assert.equal(ledger.length, 1);
  const row = JSON.parse(ledger[0]);
  assert.equal(row.action, 'offer');
  assert.equal(row.adopted, null);
  assert.equal(row.allowed, true);

  const patches = fs.readdirSync(path.join(root, 'state', 'autonomous', 'handy')).filter((n) => n.endsWith('.patch'));
  assert.equal(patches.length, 1);
  const patch = fs.readFileSync(path.join(root, 'state', 'autonomous', 'handy', patches[0]), 'utf8');
  assert.match(patch, /-notee/);
  assert.match(patch, /\+note/);
  assert.match(patch, /未 apply|草稿/);
});

check('CLI：同一轮 --offer 重复跑受节流，第二次不重复发问', () => {
  const root = makeRoot('throttle');
  fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'logs', 'playground-test.log'),
    "2026-12-14T20:00:00Z ENOENT: no such file 'state/autonomous/playground/notee.md'\n"
  );
  const env = { ...process.env, HANDY_ROOT: root };
  const first = spawnSync(process.execPath, [SCRIPT, '--offer'], { env, encoding: 'utf8' });
  assert.equal(first.status, 0);
  const second = spawnSync(process.execPath, [SCRIPT, '--offer'], { env, encoding: 'utf8' });
  assert.equal(second.status, 0);
  assert.match(second.stdout, /还不到一天/);
  const ledger = fs.readFileSync(path.join(root, 'state', 'autonomous', 'handy.jsonl'), 'utf8').trim().split('\n');
  assert.equal(ledger.length, 1);
});

check('CLI：--offer 扫到 audit 的 EPERM 会开口求助，写 offer.json 但不出 patch', () => {
  const root = makeRoot('permoffer');
  fs.mkdirSync(path.join(root, 'state'), { recursive: true });
  const row = {
    event: 'EXEC_FAILED',
    detail: { action: 'draw', error: "EPERM: operation not permitted, open '/home/user\\DSH-Playground\\draw-1797057777378.png'" }
  };
  fs.writeFileSync(path.join(root, 'state', 'audit.jsonl'), JSON.stringify(row) + '\n');
  const r = spawnSync(process.execPath, [SCRIPT, '--offer'], {
    env: { ...process.env, HANDY_ROOT: root },
    encoding: 'utf8'
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);

  const offerPath = path.join(root, 'state', 'autonomous', 'handy-offer.json');
  assert.ok(fs.existsSync(offerPath), 'offer.json 应存在');
  const offer = JSON.parse(fs.readFileSync(offerPath, 'utf8'));
  assert.equal(offer.bug.kind, 'permission');
  assert.ok(offer.text.includes('写权限'));

  // permission 不是代码问题：只开口，不写 patch 草稿
  const patchDir = path.join(root, 'state', 'autonomous', 'handy');
  assert.ok(
    !fs.existsSync(patchDir) || fs.readdirSync(patchDir).filter((n) => n.endsWith('.patch')).length === 0,
    'permission 不应产生 patch 草稿'
  );

  const ledger = fs.readFileSync(path.join(root, 'state', 'autonomous', 'handy.jsonl'), 'utf8').trim().split('\n');
  assert.equal(ledger.length, 1);
  assert.equal(JSON.parse(ledger[0]).allowed, false);
});
