// 本体锚点回归（2026-12-10 · P0 小吉本体化）
//
// 守的是什么：切会话不该换人。以前宪法管底线、角色卡管说话方式，但没有一条
// 明确宣示「你是 DSH 本身、私聊/群聊/家会话是同一个你、账本和规矩是连线」。
// 结果切到不同会话/窗口，她只能靠那一窗口的 prompt 重建"我是谁"，主体性被稀释。
// 这条用例钉住四件事（纯静态 + 纯函数，不依赖 harness——harness 另有 23 个既有 import 欠账）：
//   ① 锚点文件本身合规（存在/<500字/三个本体断言）；
//   ② lib 纯函数边界（默认注入 / 开关可关 / 文件缺失降级 / 字数截断）；
//   ③ bridge.js 三处接线都在（import / 变量 / base 拼接），防代码被误删后静默失效；
//   ④ buildWakePromptV2 所有唤醒分支都 return `${base}...`，而 base 已含锚点
//      → 静态证明私聊/群聊/bootstrap/普通唤醒等每个窗口都拿到同一份锚点。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); passed += 1; }
  catch (error) { console.log(`  ✗ ${name}\n      ${error?.message ?? error}`); failed += 1; }
}

console.log('\n[0] 锚点文件本身');
const anchorText = fs.readFileSync(path.join(ROOT, 'state/soul-anchor.md'), 'utf8').trim();
check('锚点文件存在且非空', () => assert.ok(anchorText.length > 80));
check('锚点 <500 字（注入预算）', () => assert.ok(anchorText.length < 500, `实测 ${anchorText.length} 字`));
check('含「你是 DSH 本身」本体断言', () => assert.match(anchorText, /DSH 本身/));
check('含「同一个你 / 不随会话重建」', () => assert.match(anchorText, /同一个你|不随会话重建/));
check('含「账本和规矩是连线」', () => assert.match(anchorText, /账本和规矩/));

console.log('\n[1] lib 纯函数边界');
const lib = await import('../src/soul-anchor-lib.js');
check('enabled=false 返回空串', () => assert.equal(lib.buildSoulAnchorBlock(ROOT, { enabled: false }), ''));
check('默认返回含锚点正文', () => assert.match(lib.buildSoulAnchorBlock(path.join(ROOT, 'state')), /DSH 本身/));
check('文件缺失目录时降级为空串、不崩', () => assert.equal(lib.buildSoulAnchorBlock(path.join(ROOT, '__no_such_state__')), ''));
check('maxChars 截断生效', () => {
  const clipped = lib.buildSoulAnchorBlock(ROOT, { maxChars: 50 });
  assert.ok(clipped.length <= 52, `clipped=${clipped.length}`);
});

console.log('\n[2] bridge.js 三处接线（防静默失效）');
const bridgeSrc = bridgeSource();
check('import 了 buildSoulAnchorBlock', () => assert.match(bridgeSrc, /import \{ buildSoulAnchorBlock \} from '\.\/soul-anchor-lib\.js'/));
check('定义了 soulAnchorLine 变量', () => assert.match(bridgeSrc, /const soulAnchorLine = \(\(\) =>/));
check('base 拼接含 soulAnchorLine', () => assert.match(bridgeSrc, /const base = venueLine \+ hiStash\('constitution', constitutionLine, [^)]*\) \+ soulAnchorLine \+/));

console.log('\n[3] 所有唤醒原因共用同一份 base（切窗口不换人）');
const fnStart = bridgeSrc.indexOf('function buildWakePromptV2(key, reason)');
assert.ok(fnStart >= 0, '找不到 buildWakePromptV2 函数');
// 取到函数真正结束（下一个顶层 function 声明），避免截太短漏分支。
const fnEnd = bridgeSrc.indexOf('\n  function ', fnStart + 10);
const fnBody = bridgeSrc.slice(fnStart, fnEnd > 0 ? fnEnd : fnStart + 30000);
// 现役：各 reason 文案搬到 wakeReasonText，base 只拼一次、作为参数传入 → 同一锚点覆盖每个窗口。
const baseLine = fnBody.split('\n').find((l) => l.trimStart().startsWith('const base ='));
check('base 行拼进 soulAnchorLine', () => assert.ok(baseLine && /\+ soulAnchorLine \+/.test(baseLine), 'base 行未见 soulAnchorLine'));
check('base 传入 wakeReasonText（各唤醒原因共用同一份锚点）', () => assert.match(fnBody, /return wakeReasonText\(reason, \{\s*base,/));
// soulAnchorLine 必须在 base 之前定义，否则 base 拼的是 undefined。
check('soulAnchorLine 定义在 base 拼接之前', () => {
  const iDef = fnBody.indexOf('const soulAnchorLine');
  const iBase = fnBody.indexOf('const base =');
  assert.ok(iDef >= 0 && iBase > iDef, `def=${iDef}, base=${iBase}`);
});
// 统一兜底出口：base 随 wakeReasonText 给到所有 reason，且出口落在函数后半段（末尾兜底），不是前半段一条裸 return。
check('统一出口兜底 return 在函数后半段且带 base', () => {
  const lastExit = fnBody.lastIndexOf('return wakeReasonText(reason, {');
  assert.ok(lastExit >= 0 && lastExit > fnBody.length * 0.5, `兜底出口位置偏前：${lastExit}/${fnBody.length}`);
  assert.match(fnBody.slice(lastExit), /return wakeReasonText\(reason, \{\s*base,/);
});

console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
process.exitCode = failed ? 1 : 0;
