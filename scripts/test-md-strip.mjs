// Markdown 标记出站收口测试（2026-11-20）
// 现场：私聊里出现字面量 `**最上头的瞬间，是第一条就刷到「小鱼的月亮」。**`。
// 直接 import 线上 src/ 的真代码，测的不是复刻副本。
import { stripMarkdownMarkers, mdToPlain } from '../src/md-to-plain.js';
import { sanitizeOutgoingBubbles } from '../src/reply/reply-quality.js';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}  ${extra}`); }
}

console.log('\n【摘标记：成对粗体】');
check('截图原句两段粗体全摘净',
  stripMarkdownMarkers('**最上头的瞬间，是第一条就刷到「小鱼的月亮」。**\n\n**11-03 那天我在屋里画的那张看月亮，被人搬上抖音，132万赞——**看见自己的画被那么多人看过时')
  === '最上头的瞬间，是第一条就刷到「小鱼的月亮」。\n\n11-03 那天我在屋里画的那张看月亮，被人搬上抖音，132万赞——看见自己的画被那么多人看过时');
check('区间内含单个星号也能配对（mdToPlain 这条会留残渣）',
  stripMarkdownMarkers('**笑*死我了**') === '笑*死我了',
  stripMarkdownMarkers('**笑*死我了**'));
check('三连粗斜',
  stripMarkdownMarkers('***真的***') === '真的', stripMarkdownMarkers('***真的***'));
check('英文加粗', stripMarkdownMarkers('**hello** world') === 'hello world');
check('落单的 ** 直接删（断流/被切条）',
  stripMarkdownMarkers('**半截话没有收尾') === '半截话没有收尾',
  stripMarkdownMarkers('**半截话没有收尾'));

console.log('\n【保留：正文里的正常符号】');
check('宽松乘法式不动', stripMarkdownMarkers('2 * 3 * 4') === '2 * 3 * 4');
check('紧凑乘法式不动', stripMarkdownMarkers('5*8=40') === '5*8=40');
check('颜文字不动', stripMarkdownMarkers('(๑•̀ㅂ•́)و✧ 开心开') === '(๑•̀ㅂ•́)و✧ 开心开');
check('__init__ 这类技术词不动', stripMarkdownMarkers('__init__ 这个名字') === '__init__ 这个名字');
check('~~波浪线语气不动', stripMarkdownMarkers('好开心~~') === '好开心~~');
check('列表符不动（聊天里读着像人话）', stripMarkdownMarkers('- 第一条\n- 第二条') === '- 第一条\n- 第二条');
check('单斜体成对时摘', stripMarkdownMarkers('*斜体*和正常字') === '斜体和正常字');
check('行首标题符摘掉', stripMarkdownMarkers('## 最上头') === '最上头');
check('行内代码反引号摘掉', stripMarkdownMarkers('看 `config.json` 那一行') === '看 config.json 那一行');
check('纯文本原样返回', stripMarkdownMarkers('今天好累，先睡了。') === '今天好累，先睡了。');
check('空值不炸', stripMarkdownMarkers(undefined) === '' && stripMarkdownMarkers('') === '');

console.log('\n【接线：所有出站端点共用的清洁层】');
const one = sanitizeOutgoingBubbles(['**最上头的瞬间，是第一条就刷到「小鱼的月亮」。**\n11-03 那天我被人搬上抖音，132万赞。'], { maxBubbles: 1, merge: false });
check('气泡里不再有 **', !one.messages[0].includes('**'), JSON.stringify(one.messages));
check('正文一个字都没少', one.messages[0].startsWith('最上头的瞬间') && one.messages[0].endsWith('132万赞。'), JSON.stringify(one.messages));
const many = sanitizeOutgoingBubbles(['**第一句**', '第二句 **加粗** 在中间'], { maxBubbles: 0 });
check('多条逐一摘净',
  many.messages.length === 2 && !many.messages.join('').includes('**'), JSON.stringify(many.messages));
// 幂等：兜底转发路径先跑 mdToPlain 再跑本层，第二遍不得引入新标记/丢字。
// 注意 sanitizeOutgoingBubbles 会按空行拆气泡（设计行为），所以比较拼接后的全文，
// 而不是 messages[0]——旧判据把拆气泡误判成「不幂等」。
const viaPlain = mdToPlain('**最上头的瞬间**\n\n**11-03 那天**');
const twice = sanitizeOutgoingBubbles([viaPlain], { maxBubbles: 0 });
const rejoined = twice.messages.join('\n\n');
check('mdToPlain 之后再过一遍是幂等的',
  rejoined === viaPlain && !rejoined.includes('**'),
  JSON.stringify({ viaPlain, messages: twice.messages, rejoined }));
check('摘完只剩标记的气泡被丢弃', sanitizeOutgoingBubbles(['**', '真话'], { maxBubbles: 0 }).messages.length === 1);

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
