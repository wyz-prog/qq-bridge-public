// text-guards.js 的行为证明（第二十三刀）。
//
// 这 5 个函数原来埋在 bridge.js 里，只能靠起整个 bot 才能碰；搬出来之后每个判据都要有断言，
// 否则「搬走」只是换了个文件放，并没有变得可验证。
//
// 重点守三类错：
// ① 脱敏漏掉 g 标志 → 只替换第一处，日志里第二处真 token 就漏了；
// ② ownerQQ 接受 0 / 负数 / 小数 / 超安全整数 → 白名单判据被绕过；
// ③ 白名单列表把非数字塞进去 → 群里 @ 错人，或者 deny 规则静默失效。
import assert from 'node:assert/strict';
import {
  escapeCqText, unquoteJsonString, normalizeOwnerQQ, normalizeIdList, sanitizeRoleName, createRedactor,
} from '../src/text/text-guards.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + (e && e.message)); }
}
const throws = (fn, re) => assert.throws(fn, re);

console.log('【escapeCqText：不让 [CQ: 被当成 CQ 码】');
t('标准 CQ 码改成全角冒号', () => assert.equal(escapeCqText('[CQ:face,id=1]'), '[CQ：face,id=1]'));
t('小写 cq 也拦', () => assert.equal(escapeCqText('[cq:at,qq=1]'), '[CQ：at,qq=1]'));
t('多处出现全部替换', () => assert.equal(escapeCqText('[CQ:a][CQ:b]'), '[CQ：a][CQ：b]'));
t('null 变空串而不是 "null"', () => assert.equal(escapeCqText(null), ''));
t('数字入参被当成字符串处理', () => assert.equal(escapeCqText(123), '123'));

console.log('【unquoteJsonString：模型把消息序列化成 JSON 字符串】');
t('带引号的字符串解包', () => assert.equal(unquoteJsonString('"你好"'), '你好'));
t('前后空格不影响解包', () => assert.equal(unquoteJsonString('  "a b"  '), 'a b'));
t('空引号解成空串', () => assert.equal(unquoteJsonString('""'), ''));
t('普通文本原样返回', () => assert.equal(unquoteJsonString('普通文本'), '普通文本'));
t('坏 JSON 原样返回，不抛错', () => assert.equal(unquoteJsonString('"没闭合'), '"没闭合'));
t('非字符串原样返回（数字）', () => assert.equal(unquoteJsonString(5), 5));
t('非字符串原样返回（对象）', () => {
  const o = { a: 1 };
  assert.equal(unquoteJsonString(o), o);
});

console.log('【normalizeOwnerQQ：管理员 QQ 必须是正整数】');
t('null / undefined / 空串 → null（未设置）', () => {
  assert.equal(normalizeOwnerQQ(null), null);
  assert.equal(normalizeOwnerQQ(undefined), null);
  assert.equal(normalizeOwnerQQ('   '), null);
});
t('数字串转成 number', () => assert.equal(normalizeOwnerQQ('12345'), 12345));
t('带空格也能解析', () => assert.equal(normalizeOwnerQQ(' 12345 '), 12345));
t('字母 → 抛错', () => throws(() => normalizeOwnerQQ('abc'), /正整数/));
t('负数 → 抛错', () => throws(() => normalizeOwnerQQ('-1'), /正整数/));
t('0 → 抛错（不能拿 0 当管理员）', () => throws(() => normalizeOwnerQQ('0'), /正整数/));
t('小数 → 抛错', () => throws(() => normalizeOwnerQQ('1.5'), /正整数/));
t('超出安全整数 → 抛错', () => throws(() => normalizeOwnerQQ('99999999999999999999'), /正整数/));

console.log('【normalizeIdList：白黑名单只留数字】');
t('非数组 → 空列表', () => {
  assert.deepEqual(normalizeIdList(null), []);
  assert.deepEqual(normalizeIdList('123'), []);
  assert.deepEqual(normalizeIdList({ 0: '1' }), []);
});
t('数字与数字串混排，去空格后保序', () => assert.deepEqual(normalizeIdList(['1', ' 2 ', 3]), ['1', '2', '3']));
t('非数字项被清掉（含空串）', () => assert.deepEqual(normalizeIdList(['a', '', '7', 'x1']), ['7']));

console.log('【sanitizeRoleName：角色名只留安全字符】');
t('空格与标点被去掉，中文保留', () => assert.equal(sanitizeRoleName('傲娇 助手!'), '傲娇助手'));
t('下划线与连字符保留', () => assert.equal(sanitizeRoleName('a-b_c'), 'a-b_c'));
t('null → 空串', () => assert.equal(sanitizeRoleName(null), ''));

console.log('【createRedactor：脱敏必须替换全部命中】');
const redact = createRedactor({ pattern: /tok_[a-z]+/, tokens: new Set(['SECRET-TOKEN']) });
t('pattern 不带 g 也替换所有命中（否则第二处真 token 会漏）', () => {
  assert.equal(redact('a tok_aaa b tok_bbb'), 'a *** b ***');
});
t('已知 token 被逐个抹掉', () => assert.equal(redact('x SECRET-TOKEN y'), 'x *** y'));
t('pattern 与 token 同时命中', () => assert.equal(redact('tok_zz SECRET-TOKEN'), '*** ***'));
t('未命中原样返回', () => assert.equal(redact('干净文本'), '干净文本'));
t('null → 空串', () => assert.equal(redact(null), ''));
t('token 为空串时不许把整段打成 ***', () => {
  const r = createRedactor({ pattern: null, tokens: ['', 'A'] });
  assert.equal(r('ABC'), '***BC');
});
t('pattern 已带 g 时不会重复加标志（与不带 g 的结果一致）', () => {
  const noG = createRedactor({ pattern: /x/ })('xx');
  const withG = createRedactor({ pattern: /x/g })('xx');
  assert.equal(withG, noG);
  assert.equal(withG, '******');
});
t('没传参数时也能安全调用', () => {
  const r = createRedactor();
  assert.equal(r('原样'), '原样');
});

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail) process.exitCode = 1;