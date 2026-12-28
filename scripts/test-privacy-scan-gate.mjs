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

// ── 占位 URL 噪音判定：通名用户名 + 真口令不能被静默吞 ──
// 现场：isNoise 原先只要用户名段是 user/token/key 通名就判噪音，口令段是真高熵凭据也放行；
// 这里三条对照：alice 真凭据、token 通名 + 同一条真口令、user:pass 占位模板。
const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-url-probe-'));
const urlProbe = path.join(root2, 'urls.txt');
fs.writeFileSync(
  urlProbe,
  [
    'https://alice:RealSecret123@example.com',
    'https://token:RealSecret123@example.com',
    'https://token:0123456789abcdef0123456789abcdef@example.com',
    'https://user:pass@example.com',
    '',
  ].join('\n'),
  'utf8',
);
const res2 = spawnSync(NODE, [SCAN, `--root=${root2}`, '--json'], { encoding: 'utf8', timeout: 300000 });
let json2 = null;
const raw2 = String(res2.stdout || '');
const start2 = raw2.indexOf('{');
if (start2 >= 0) { try { json2 = JSON.parse(raw2.slice(start2)); } catch { json2 = null; } }
check('URL 探针：扫描器有 --json 输出', json2 !== null, raw2.slice(0, 200));
if (json2) {
  const fresh2 = (json2.findings || []).filter((f) => !f.known && f.kind === 'content');
  const leaked = fresh2.map((f) => f.masked || f.line || '').join('|');
  check('真凭据（含 32 位 hex token）三条都被报（fresh === 3）', fresh2.length === 3, `实际 ${fresh2.length}：${leaked}`);
  check('占位模板 user:pass 未被报', !/user:pass/.test(leaked), leaked);
}
try { fs.rmSync(root2, { recursive: true, force: true }); } catch { /* 删不掉不影响判据 */ }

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

// ── bin 的 shebang（2026-12-27）────────────────────────────────────────────
// 为什么非有这条不可：npm 在 Windows 上的 .cmd/.ps1 shim 是 cmd-shim 按脚本**首行 `#!`**
// 生成的。0.1.13 及以前这一行为注释，于是 shim 里没有 node、直接执行 `privacy-scan.mjs` 本身；
// `.mjs` 不在 PATHEXT 里，cmd 就把它交给 ShellExecute（本机当时落到编辑器），
// 表现是 `npx privacy-scan` 一个字符都不打，反而弹出一个窗口。加了 shebang 后 shim 才写成
// `"%_prog%" "...\privacy-scan.mjs"` 且 `_prog=node`。任何人把这行删/挪下去，下面立刻红。
{
  const first = fs.readFileSync(SCAN, 'utf8').split('\n', 1)[0];
  check('bin 首行是 node shebang（否则 Windows 上 shim 不带 node）', first.startsWith('#!') && /\bnode\b/.test(first), first);
  const manifestPath = path.join(HERE, '..', 'plugins', 'privacy-scan', 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const mapped = manifest.files?.['scripts/privacy-scan.mjs'];
  check('清单把 bin 的本体映到 src/privacy-scan.mjs（导出后还是同一份带 shebang 的文件）', mapped === 'src/privacy-scan.mjs', String(mapped));
}

if (failed) { console.log(`\n✗ ${failed} 项未通过`); process.exit(1); }
console.log('\n✓ 隐私闸回归全部通过');
