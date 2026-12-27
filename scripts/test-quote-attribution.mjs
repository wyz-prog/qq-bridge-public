// 引用判定 / 人称归属 / 发送记账回归测试（2026-12-08）
//
// 现场（老大私聊 01:05–01:09）：
//   ① 01:05 小吉发「亲够了就睡，不睡别烦我」（文字 + 表情的组合，文字走 sendBurstToQQ，
//      本地只记了文本、messageId=null，也没进 aiSent / 复读账本）；
//   ② 01:02 与 01:04 同一句「忍心，困了就得睡…」连发两遍（复读闸看不见 burst 通道）；
//   ③ 01:09 老大引用 01:05 那句问「是不是你说的」，get_msg 返回的却是另一句
//      「锅是群里的，碗是你的」，模型答了错误的那句话。
//
// 修法：
//   A. 引用解析本地优先（findLocalReplyInfo），本地有 id 就不问网关；
//   B. 引用行带相对时间（formatQuoteAge）；
//   C. sendBurstToQQ 回传 messageId + 写复读账本；文字+表情改 await + recordSentMessagesV2；
//   D. 补历史时按文本+时间认领旧账的真 id（adoptHistoryIds）；
//   E. 提示词补齐「引用块内你我他按被引用人算」。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bridgeSource } from './lib/bridge-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = 0;
const check = (label, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!cond) failed += 1;
};

// ── 1. formatQuoteWhen 真实行为 ─────────────────────────────────────────
const { formatQuoteWhen } = await import(pathToFileURL(path.join(ROOT, 'src/quote-meta.js')).href);
const NOW = new Date(2026, 11, 8, 1, 30, 0).getTime(); // 2026-12-08 01:30 本地时区
check('今天：只给时分', formatQuoteWhen(new Date(2026, 11, 8, 1, 5, 0).getTime(), NOW) === '今天01:05');
check('昨天：标昨天', formatQuoteWhen(new Date(2026, 11, 7, 23, 40, 0).getTime(), NOW) === '昨天23:40');
check('更早：月-日 时:分', formatQuoteWhen(new Date(2026, 11, 5, 21, 13, 0).getTime(), NOW) === '12-05 21:13');
check('缺失时间不显示', formatQuoteWhen(0, NOW) === '' && formatQuoteWhen(null, NOW) === '');
check('非法时间不显示', formatQuoteWhen('abc', NOW) === '');

// ── 2. bridge.js 接线静态核对 ───────────────────────────────────────────
const src = bridgeSource();
// 入站段渲染（含引用时间行）第二十四刀搬到 message-segments.js，静态核对要跟着走。
const segSrc = fs.readFileSync(path.join(ROOT, 'src/message-segments.js'), 'utf8');
const needleSeg = (label, pattern) => check(label, pattern.test(segSrc));
// 文字+表情的记账段（sendMemeHandler）第三十六刀搬到 console-routes-media-send.js，核对跟着搬。
const mediaSrc = fs.readFileSync(path.join(ROOT, 'src/console-routes/console-routes-media-send.js'), 'utf8');
const needleMedia = (label, pattern) => check(label, pattern.test(mediaSrc));
const needle = (label, pattern) => check(label, pattern.test(src));

needle('引用解析有本地优先入口', /function findLocalReplyInfo\(kind, convId, messageId, selfId\)/);
needle('本地能对上 id 就不问网关',
  /const local = findLocalReplyInfo\(kind, convId, messageId, selfId\);\s*\n\s*if \(local\) \{/);
needle('本地账按会话 + 真 id 精确匹配',
  /String\(m\.messageId\) !== String\(messageId\)/);
needle('网关结果多一道 message_type 归属校验',
  /String\(rawType\) !== String\(kind\)/);
needle('网关结果带回毫秒时间', /time: Number\(raw\.time\) > 0 \? Number\(raw\.time\) \* 1000 : 0/);
needleSeg('引用行渲染带绝对时间', /const when = formatQuoteWhen\(info\.time\);/);
needleSeg('引用行用「谁·什么时候」渲染', /const whoLine = when \? `\$\{who\}·\$\{when\}` : who;/);

needle('burst 通道回传 messageId', /const burstIds = \[\];/);
needle('burst 通道把 ids 挂到返回数组', /Object\.defineProperty\(sent, 'ids', \{ value: burstIds\.slice\(\)/);
needle('burst 通道补写复读账本', /recentSendLedger\.set\(key, \[\.\.\.ledger, \{ text: msg, ts: Date\.now\(\), time: Date\.now\(\) \}\]\.slice\(-50\)\)/);
needleMedia('文字+表情改为等真发完再记账', /const burstSent = await (?:d\.)?sendBurstToQQ\(key, \[textFirst\], sendCfgMeme\);[\s\S]{0,160}(?:d\.)?recordSentMessagesV2\(key, burstSent\)/);

needle('补历史时修复旧账缺失的 messageId',
  /const fixed = adoptHistoryIds\(st, candidates\);/);
needle('修复按同文本 + 12 秒时间差认领',
  /Math\.abs\(localTime - h\.candTime\) > 12000/);
// 本地账里的表情是 [[face:酷]]，QQ 历史里是 [face:16]；不剥掉就永远对不上（01:02 那批旧账）。
const adoptBlock = src.slice(src.indexOf('function adoptHistoryIds'), src.indexOf('function adoptHistoryIds') + 1400);
check('修复前剥掉两种表情标注', adoptBlock.includes('\\[\\[face:') && adoptBlock.includes('\\[face:\\d+\\]'));

needle('提示词：引用块内的你我他按被引用人算',
  /引用方括号里的「你\/我\/他」按被引用的人算/);
needle('提示词：引用时间标签判旧话',
  /引用后面带「·今天01:05 \/ ·12-05 21:13」/);

// ── 3. 反向注入：把关键判据破坏掉，检查必须变红 ────────────────────────
const reverse = (label, pattern, mutate) => {
  const broken = mutate(src);
  check(`反向注入（${label}）`, broken !== src && !pattern.test(broken));
};
reverse('去掉本地优先', /const local = findLocalReplyInfo\(kind, convId, messageId, selfId\);/,
  (s) => s.replace('const local = findLocalReplyInfo(kind, convId, messageId, selfId);', 'const local = null;'));
{
  const broken = mediaSrc.replace('d.recordSentMessagesV2(key, burstSent);', '/* 丢了 */');
  check('反向注入（去掉 burst 记账）', broken !== mediaSrc && !/recordSentMessagesV2\(key, burstSent\)/.test(broken));
}
{
  const whenLine = 'const when = formatQuoteWhen(info.time);';
  const broken = segSrc.replace(whenLine, "const when = '';");
  check('反向注入（去掉时间渲染）', broken !== segSrc && !/const when = formatQuoteWhen\(info\.time\);/.test(broken));
}
reverse('去掉引用块人称规则', /引用方括号里的「你\/我\/他」按被引用的人算/,
  (s) => s.replace('引用方括号里的「你/我/他」按被引用的人算', '引用里的代词不清楚'));

// 旧写法不该回来：fire-and-forget 直接把 null id 写进 recentMessages
check('没有退回「burst 不 await 就记 null id」的旧写法',
  !/sendBurstToQQ\(key, \[textFirst\], sendCfgMeme\);\s*\n\s*st\.recentMessages\.push\(\{\s*\n\s*messageId: null,/.test(src));

console.log(failed === 0 ? '\n✅ 引用判定 / 人称归属 / 发送记账测试通过' : `\n❌ ${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
