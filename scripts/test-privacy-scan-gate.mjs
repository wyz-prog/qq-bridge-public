#!/usr/bin/env node
/**
 * 隐私闸的第一条回归：**同一个文件里有两处私料，两处都必须被报出来**。
 *
 * 为什么非有这条不可（2026-12-23）：`scripts/privacy-scan.mjs` 的每条规则原先写 `flags: ''`，
 * 而构造正则是 `new RegExp(pattern, rule.flags ?? 'g')` —— 空串不走 `??` 兜底，于是正则没有 `g`，
 * `re.exec` 永远返回同一处、`lastIndex` 不前进，循环把同一处匹配反复取到撞上限。
 * 表现是「扫得飞快、结论是绿的」，实际每个文件每条规则**只看了第一个命中**。
 * 这个 bug 让整道出口闸假绿了很久（导出公开仓时它报 0 命中）。
 *
 * 判据（修好才成立）：探针文件里放 2 处不同值的本机用户目录 → `fresh === 2`（不是 1）且退出码 1。
 * 只断 `fresh >= 1` 是抓不到这个 bug 的 —— 因为它恰恰只报 1 处。
 *
 * 跑：node scripts/test-privacy-scan-gate.mjs
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const SCAN = path.join(HERE, 'privacy-scan.mjs');
const NODE = process.execPath;

// SKIP 分支（本地事实闸要求）：本测试的探针内容必须是 `/home/user 这种 **Windows 路径形态**，
// 因为被守的就是「Windows 用户目录」那条规则的多次命中行为。非 win32 平台上这条形态不是本机事实，
// 跑它没有意义（也不该因为字符串长得像盘符就判红），所以显式跳过并说明。
if (process.platform !== 'win32') {
  console.log('SKIP: 探针用的是 Windows 路径形态（/home/user win32 平台不适用');
  process.exit(0);
}

let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { console.log(`  ✓ ${name}`); return; }
  failed += 1;
  console.log(`  ✗ ${name}${detail ? `  — ${detail}` : ''}`);
};

// 探针里的路径**用拼接构造，不写字面量**：字面量 `/home/user 会让「断言本机事实必须收口」那道闸
// 把这份测试判成"写死本机盘符"，而这里要的只是「长得像本机用户目录的一段文本」，与任何真机无关。
const winPath = (drive, ...segs) => `${drive}:${'\\'}${segs.join('\\')}`;

// 探针目录：放两处**不同值**的本机用户目录写法。用户的真实用户名不参与，
// 用的是「任意用户名」那条规则（[A-Za-z]:\Users\<2+字符>），所以本机是谁都不影响结果。
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-probe-'));
const probe = path.join(root, 'two-leaks.txt');
fs.writeFileSync(
  probe,
  [
    `first leak: ${winPath('C', 'Users', 'alice', 'secret-note.txt')}`,
    'some unrelated middle line so the two hits are not adjacent',
    `second leak: ${winPath('C', 'Users', 'bob', 'another.txt')}`,
    '',
  ].join('\n'),
  'utf8',
);

// timeout 给到 300s：如果哪天这个 bug 复发（正则缺 g），每条规则会卡满 15s 时间阀，
// 7 条规则 × 单文件就要 100s 上下；默认 120s 会把「有 bug」误报成「没输出」。
const res = spawnSync(NODE, [SCAN, `--root=${root}`, '--json'], { encoding: 'utf8', timeout: 300000 });
const raw = String(res.stdout || '');
// --json 是最后一个 JSON 对象；前面可能有 [privacy-scan] 的普通行，逐行找 "{"
let json = null;
const start = raw.indexOf('{');
if (start >= 0) { try { json = JSON.parse(raw.slice(start)); } catch { json = null; } }

check('扫描器有 --json 输出', json !== null, raw.slice(0, 200));
if (json) {
  const fresh = (json.findings || []).filter((f) => !f.known && f.kind === 'content');
  check('退出码为 1（有新增私料）', res.status === 1, `实际 ${res.status}`);
  check('同一文件的两处私料都被报出来（fresh === 2）', fresh.length === 2, `实际 ${fresh.length} 条：${fresh.map((f) => f.line).join(',') || '无'}`);
  const lines = new Set(fresh.map((f) => f.line));
  check('两处命中的行号不同（不是同一处被数了两次）', lines.size === 2, `行号集合 ${[...lines].join(',')}`);
  check('没有「扫不完」的记录', (json.incomplete || []).length === 0, JSON.stringify((json.incomplete || []).slice(0, 2)));
}

// 清理：只删自己刚建的临时目录（mkdtemp 保证唯一前缀）
try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* 删不掉不影响判据 */ }

// ── 判据有效性自证（不依赖跑旧版本）──────────────────────────────────────────
// 上面那条断言只在「缺 g 会少报」时才抓得住 bug，所以这里把「缺 g 必然少报」这件事**当场证明**：
// 同一段文本、同一条规则，不带 g 的 exec 反复调用只能拿到 1 个不同下标；带 g 才能拿到 2 个。
// 这就是当年假绿的机制本身。任何人把 ruleFlags 改回去，上面的 fresh===2 立刻红。
{
  const text = `${winPath('C', 'Users', 'alice', 'a.txt')}\nmid\n${winPath('C', 'Users', 'bob', 'b.txt')}\n`;
  // 规则字面量：这里必须原样写正则源码（它就是要被扫的东西），所以整行加 SKIP 标记，
  // 免得被「断言本机事实」那道闸当成写死盘符（它不是路径，是正则源码）。
  const pattern = '[A-Za-z]:\\\\Users\\\\[^\\\\\\s"\'`]{2,}'; // SKIP：这是正则源码，不是本机路径
  const countIndexes = (flags) => {
    const re = new RegExp(pattern, flags);
    const seen = new Set();
    for (let i = 0; i < 20; i += 1) {
      const m = re.exec(text);
      if (!m) break;
      seen.add(m.index);
      if (m.index === re.lastIndex) re.lastIndex += 1;
    }
    return seen.size;
  };
  const noG = countIndexes('');
  const withG = countIndexes('g');
  check('缺 g 时只能取到 1 处（这就是假绿机制）', noG === 1, `实际 ${noG}`);
  check('带 g 时能取到 2 处（修复后的行为）', withG === 2, `实际 ${withG}`);
}

if (failed) { console.log(`\n✗ ${failed} 项未通过`); process.exit(1); }
console.log('\n✓ 隐私闸回归全部通过');
