// 判据：parseMessages 归一（src/send-message-parse.js）
// 口径：四种入参形态都必须落成「干净字符串数组」，空值一律丢掉；这条错了的典型症状是
// 「模型把消息写成 JSON 数组串，单发端点正常、连发端点把 ["a","b"] 当一句话发出去」。
//   M1 数组：去空格、丢空串
//   M2 JSON 数组串 → 拆成多条
//   M3 JSON 字符串 → 还原成一条（"\""你好\"" → 你好）
//   M4 纯文本 → 一条
//   M5 空 / null / 数字 → 空数组
//   M6 非法 JSON 串 → 当纯文本，不抛
import { parseMessages } from '../src/send-message-parse.js';

let pass = 0; const fails = [];
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fails.push(n); console.log(`  ✗ ${n}${x ? ' — ' + x : ''}`); } };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

ok('M1 数组去空格丢空串', eq(parseMessages([' a ', '', 'b']), ['a', 'b']));
ok('M2 JSON 数组串拆多条', eq(parseMessages('["第一句","第二句"]'), ['第一句', '第二句']));
ok('M3 JSON 字符串还原一条', eq(parseMessages('"你好"'), ['你好']), JSON.stringify(parseMessages('"你好"')));
ok('M4 纯文本一条', eq(parseMessages('  就一句话 '), ['就一句话']));
ok('M5 空值 → 空数组', eq(parseMessages(null), []) && eq(parseMessages(''), []) && eq(parseMessages(42), []) && eq(parseMessages(undefined), []));
ok('M6 非法 JSON 当纯文本', eq(parseMessages('[不是数组'), ['[不是数组']) && eq(parseMessages('"未闭合'), ['"未闭合']));

console.log(`\n${pass}/${pass + fails.length} 通过${fails.length ? '，失败：' + fails.join(' / ') : ''}`);
process.exit(fails.length ? 1 : 0);