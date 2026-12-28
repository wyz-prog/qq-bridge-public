// 精简批次 A-1 判据：纯函数/文案常量外移
// 红阶段：模块不存在 → 动态 import 抛错；接入点断言同时红。
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
let pass = 0, fail = 0;
function ok(name, fn) {
  try { fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}: ${e.message}`); }
}

const pure = await import(pathToFileURL(join(root, 'src', 'pure-helpers.js')).href);
const tpl = await import(pathToFileURL(join(root, 'src', 'prompt-templates.js')).href);

console.log('--- pure-helpers: isMineMessage ---');
ok('P1 isSelf=true', () => assert.equal(pure.isMineMessage({ isSelf: true }), true));
ok('P2 sender=我', () => assert.equal(pure.isMineMessage({ sender: '我' }), true));
ok('P3 sender=小吉', () => assert.equal(pure.isMineMessage({ sender: '小吉' }), true));
ok('P4 sender=对方 false', () => assert.equal(pure.isMineMessage({ sender: '对方' }), false));
ok('P5 null false', () => assert.equal(pure.isMineMessage(null), false));
ok('P6 空对象 false', () => assert.equal(pure.isMineMessage({}), false));
ok('P7 sender 非字符串安全', () => assert.equal(pure.isMineMessage({ sender: 123 }), false));

console.log('--- pure-helpers: relativeAgeText ---');
const NOW = 1_700_000_000_000;
ok('R1 非数字→时间不详', () => assert.equal(pure.relativeAgeText('abc', NOW), '时间不详'));
ok('R2 0→时间不详', () => assert.equal(pure.relativeAgeText(0, NOW), '时间不详'));
ok('R3 当前→刚刚', () => assert.equal(pure.relativeAgeText(NOW, NOW), '刚刚'));
ok('R4 未来→刚刚', () => assert.equal(pure.relativeAgeText(NOW + 60000, NOW), '刚刚'));
ok('R5 5分钟', () => assert.equal(pure.relativeAgeText(NOW - 5 * 60000, NOW), '5 分钟前'));
ok('R6 2小时', () => assert.equal(pure.relativeAgeText(NOW - 2 * 3600_000, NOW), '2 小时前'));
ok('R7 3天', () => assert.equal(pure.relativeAgeText(NOW - 3 * 24 * 3600_000, NOW), '3 天前'));

console.log('--- prompt-templates 内容保真 ---');
ok('T1 PRONOUN_HINT 含身份词表', () => assert.match(tpl.PRONOUN_HINT, /【谁在说话/));
ok('T2 PRONOUN_HINT 尾句在', () => assert.match(tpl.PRONOUN_HINT, /别按口气猜/));
ok('T3 NO_META_NARRATION 含系统动作', () => assert.match(tpl.NO_META_NARRATION, /别报告系统动作/));
// 2026-12-26（收口 984849b）：看图那条只准说行为约束，不准再钉「别先报一句『看到了』」这种具体句式。
// 钉句子=替她决定用词，她只学到模板；行为约束（同一张图别重复报）才留得住，说法交给她自己。
ok('T3b 看图那条是行为约束、没钉具体句式', () => {
  assert.match(tpl.NO_META_NARRATION, /同一张图/);
  assert.equal(tpl.NO_META_NARRATION.includes('别先报一句'), false);
});
ok('T4 TOOL_REAL_NAME_LINE 用现役裸名 qq_say', () => {
  assert.match(tpl.TOOL_REAL_NAME_LINE, /qq_say\(\{place, text\}\)/);
  assert.doesNotMatch(tpl.TOOL_REAL_NAME_LINE, /mcp__snowluma__|qq_mark_read|wait_for_messages|set_wake_config/);
});
ok('T5 TEXT_IO_LINE 含不会发到QQ', () => assert.match(tpl.TEXT_IO_LINE, /不会发到 QQ/));
ok('T6 RESIDENT_RULES_MARKER 精确', () => assert.equal(tpl.RESIDENT_RULES_MARKER, '【常驻规则·每轮通用】'));
ok('T7 RESIDENT_POINTER_LINE 含指针', () => assert.match(tpl.RESIDENT_POINTER_LINE, /见系统提示词开头/));
ok('T8 出站正则命中调度自述', () => assert.equal(tpl.META_NARRATION_LINE_RE.test('没有新消息，我继续待着'), true));
ok('T9 出站正则不误伤串门', () => assert.equal(tpl.META_NARRATION_LINE_RE.test('我 19:19 去过群了'), false));

console.log('--- 接入点：拆分模块已 import 且原定义已删 ---');
const bridge = readFileSync(join(root, 'src', 'bridge.js'), 'utf8');
// 拆分后接入点分散在 stage / islands-peel 模块，聚合读入匹配 import 与旧定义。
const srcGlobs = ['bridge-islands-peel-1.js', 'bridge-stage-01.js', 'bridge-stage-02b.js',
  'bridge-stage-07b.js', 'bridge-stage-16.js', 'bridge-imports-06c.js']
  .map((f) => readFileSync(join(root, 'src', f), 'utf8')).join('\n');
ok('A1 引入 pure-helpers', () => assert.match(srcGlobs, /from '\.\/pure-helpers\.js'/));
ok('A2 引入 prompt-templates', () => assert.match(srcGlobs, /from '\.\/prompt-templates\.js'/));
ok('A3 isMineMessage 原定义已删', () => assert.equal(/\bfunction isMineMessage\b/.test(bridge), false));
ok('A4 relativeAgeText 原定义已删', () => assert.equal(/\bfunction relativeAgeText\b/.test(bridge), false));
ok('A5 PRONOUN_HINT 原定义已删', () => assert.equal(/\bconst PRONOUN_HINT\b/.test(bridge), false));
ok('A6 NO_META_NARRATION 原定义已删', () => assert.equal(/\bconst NO_META_NARRATION\b/.test(bridge), false));

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
