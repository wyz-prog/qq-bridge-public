// scripts/test-inbound-ledger-coverage.mjs —— 防复发闸：未读写入点必须交代情绪记账
//
// 为什么要这道闸（2026-12-27 现场）：
//   对方 12:36 说的那句被「重连补历史」通路补回，进了 unread，但那条通路只 push 不记情绪账。
//   结果 emotion.db 里 lastInboundAt 停在昨天 22:56、coldStreak 涨到 4，退避闸把她的
//   每一次回复都判成「凭空主动找话」按住 —— 用户看到的现象是「她不回我消息」。
//   判据已经改成认 unread（bridge-evaluate-outreach-gate.js 的 hasPendingInbound），
//   但记账本身也得对，否则 coldStreak / 孤独度长期虚高。
//
// 闸的规则：src 下每一处 `.unread.push(`，在同一段上下文里必须三选一——
//   ① 带了 updateEmotionForMessage / recordInboundAt（真记账）
//   ② 带 `no-emotion-ledger: <理由>`（明确豁免，理由必须写）
//   ③ 无 —— 判 FAIL
//
// 跑法：node scripts/test-inbound-ledger-coverage.mjs   退出码 0=过 / 1=有漏点

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const BACK = 8;    // 往上找几行（注释常在 push 前面）
const AHEAD = 28;  // 往下找几行（记账常紧跟在 push 后面）

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(m?js)$/.test(e.name)) out.push(p);
  }
  return out;
}

const PUSH = /\.unread\.push\s*\(/;
const LEDGER = /updateEmotionForMessage|recordInboundAt/;
const EXEMPT = /no-emotion-ledger/;

let pass = 0;
const fails = [];

// 把一行里的注释去掉，只留代码。
// 为什么要这层（审查 ecf9ab5e 指出）：只滤整行 // 注释是不够的 ——
//   `st.unread.push(m); // 记账见 recordInboundAt` 这种行尾注释、
//   JSDoc/块注释里提到函数名，都还能命中 LEDGER，把真漏点带绿。
// 不解析字符串里恰好出现的 //：本仓 src 没有这种写法，万一有也只是漏报方向，不会误报。
function stripComments(line) {
  let s = line.replace(/\/\*[\s\S]*?\*\//g, '');   // 单行内闭合的块注释
  if (/^\s*\*/.test(s) || /^\s*\/\*/.test(s)) return ''; // JSDoc / 未闭合块注释的续行
  const i = s.indexOf('//');
  if (i >= 0) s = s.slice(0, i);
  return s;
}

// 判定一个窗口算不算「有交代」。抽成函数是为了能被下面的自检直接调。
function verdictOf(winLines) {
  const codeWin = winLines.map(stripComments).join('\n');
  if (LEDGER.test(codeWin)) return 'ledger';
  if (EXEMPT.test(winLines.join('\n'))) return 'exempt';
  return 'missing';
}

for (const file of walk(SRC)) {
  const rel = path.relative(path.dirname(SRC), file).replace(/\\/g, '/');
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    if (!PUSH.test(line)) return;
    const win = lines.slice(Math.max(0, i - BACK), i + AHEAD + 1);
    const v = verdictOf(win);
    if (v !== 'missing') { pass++; return; }
    fails.push(`${rel}:${i + 1}  ${line.trim().slice(0, 90)}`);
  });
}

// 自检：这三种窗口的判定必须分别是 missing / exempt / ledger，否则闸本身就是坏的。
{
  const selfCases = [
    ['注释里只提函数名，没有真调用', ['// 不落 recordInboundAt', 'st.unread.push(msg);'], 'missing'],
    ['行尾注释里提函数名', ['st.unread.push(m); // 记账见 recordInboundAt'], 'missing'],
    ['JSDoc 块里提函数名', ['/** updateEmotionForMessage 会记账 */', 'st.unread.push(m);'], 'missing'],
    ['有豁免标记', ['// no-emotion-ledger: 不是新消息', 'st.unread.push(msg);'], 'exempt'],
    ['有真调用', ['st.unread.push(msg);', 'updateEmotionForMessage(k, s, t);'], 'ledger'],
  ];
  for (const [name, win, want] of selfCases) {
    const got = verdictOf(win);
    if (got !== want) {
      console.log(`✗ 闸自检失败：${name} 期望 ${want} 实得 ${got}`);
      process.exit(1);
    }
  }
  console.log('✓ 闸自检：注释里的函数名不带绿、豁免标记认、真调用认');
}

// ── 第二条闸：两条入站通路都得盖齐「三本账」，少一本就有一半漏记 ──────────
// 2026-12-27 补。上面那道只管情绪账；实测还有两处漏：
//   ① 补历史通路（bridge-memory-flow.js）只 push unread + 记情绪账，没盖看门狗时间戳
//      → state/last-inbound.json 停在上一条实时事件的时刻（实测停在 12-26 23:30），
//        心跳判「静默太久了」每隔 2 分钟白补一次历史。
//   ② 实时通路（bridge-reserved2-inbound.js）的 updateAffinityForMessage 是裸调，
//      它一抛错就把紧随其后的情绪账整段跳过：两条账共用一个执行序列，一笔挂了连坐另一笔。
// 这两条都是「同一件事有两个写入口，只改了一个」——本仓最经典的失效形态，所以必须机器守。
{
  const checks = [
    {
      name: '补历史通路（memory-flow）盖了看门狗时间戳',
      file: 'bridge-memory-flow.js',
      mustContain: [/\.unread\.push\(/, /recordInbound\s*\(target\.key\)/],
      why: '补回的历史消息同样是对方开口了；不盖戳会让静默看门狗反复白跑',
    },
    {
      name: '实时通路（reserved2-inbound）的好感记账在 try 里',
      file: 'bridge-reserved2-inbound.js',
      // 2026-12-27：原来拆成两条正则（/try { updateAffinityForMessage(/ 和 /catch(/），
      // 后者在文件任何地方出现都算过 —— 别处的 catch 能给这条带绿，等于没守住
      // 「这个 try 确实把这个调用包住了」。合并成一条绑定的正则：
      // try { … updateAffinityForMessage( … } catch ( … 必须在同一个 try 块里闭合。
      mustContain: [/try\s*\{[^}]*updateAffinityForMessage\([\s\S]*?\}\s*catch\s*\(/],
      why: '裸调会让好感账抛错时连坐情绪账',
    },
  ];
  const broken = [];
  for (const c of checks) {
    const p = path.join(SRC, c.file);
    if (!fs.existsSync(p)) { broken.push(`${c.name}：文件不存在 ${c.file}`); continue; }
    const src = fs.readFileSync(p, 'utf8');
    const miss = c.mustContain.filter((re) => !re.test(src));
    if (miss.length) broken.push(`${c.name}：${c.file} 缺 ${miss.map(String).join(' / ')} —— ${c.why}`);
  }
  if (broken.length) {
    console.log('');
    for (const b of broken) console.log(`✗ ${b}`);
    process.exit(1);
  }
  console.log(`✓ 入站双通路记账闸：${checks.length} 条规则全过`);
}

console.log(`未读写入点：${pass} 处有交代 / ${fails.length} 处漏`);
for (const f of fails) console.log(`  ✗ ${f}`);
if (fails.length) {
  console.log('');
  console.log('修法：真入站就地调 updateEmotionForMessage；不是新入站（回滚/拍一拍）加一行');
  console.log('      // no-emotion-ledger: <为什么不算对方开口>');
  process.exit(1);
}
console.log('✓ 全部未读写入点要么记情绪账、要么写明豁免理由');
