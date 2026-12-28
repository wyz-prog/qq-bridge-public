// 静止条款节流（compactRepeatBlocks）单测。
// 起因：2026-11-24 实测私聊唤醒 prompt 13.1k 字里有 6.5k 是每轮逐字相同的条款，
// 改成「首次/改动/换会话/压缩后整份发，其余轮只发点名省略项的指针」。
//
// 抽取方式用**标记文本**而不是行号：行号会在 bridge.js 每次改动后失效，
// 一个永远漂移的测试等于没有测试（本项目经验第 8 条：只有能变红的检查才配上闸）。
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// eslint-disable-next-line no-unused-vars
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 2026-12-24 修抽取口径：节流函数与它的白名单在拆分后分别住在
// src/bridge-repeat-wake.js（函数）与 src/bridge-stage-02b.js（REPEAT_BLOCK_PATTERNS /
// REPEAT_TAIL_PATTERNS）。原来按「从节流注释切到二代标记」整段抽，拆文件后那段先后顺序变了
// （二代标记跑到了前面），b <= a 直接判「抽取失败」——测试整个没跑，等于这道闸一直空转。
// 现在两处各切一段拼起来，切不到就明确报错，别静默跳过。
const RW_PATH = path.join(ROOT, 'src', 'bridge-repeat-wake.js');
const S2B_PATH = path.join(ROOT, 'src', 'bridge-stage-02b.js');
const RW_SRC = fs.readFileSync(RW_PATH, 'utf8');
const S2B_SRC = fs.readFileSync(S2B_PATH, 'utf8');

const fnStart = RW_SRC.indexOf('function compactRepeatBlocks(');
const fnEnd = RW_SRC.indexOf('function evaluateWakeTriggerV2(');
const patStart = S2B_SRC.indexOf('scope.REPEAT_BLOCK_PATTERNS = [');
const tailStart = S2B_SRC.indexOf('scope.REPEAT_TAIL_PATTERNS = [');
// 收尾按「行首若干空格 + ];」找（数组是缩进着收的，别写死 '\n];' —— 第一版就是这么判成"抽取失败"的）
const closeOf = (from) => {
  const m = /(?:^|\r?\n)[ \t]*\];/.exec(S2B_SRC.slice(from));
  return m ? from + m.index + m[0].length : -1;
};
const patEnd = patStart < 0 ? -1 : closeOf(patStart);
const tailEnd = tailStart < 0 ? -1 : closeOf(tailStart);
if (fnStart < 0 || fnEnd <= fnStart || patStart < 0 || patEnd <= patStart || tailEnd <= 0) {
  console.error('❌ 抽取失败：找不到节流函数或白名单数组（被改名/挪走了，先修测试）');
  process.exit(1);
}
// 函数体 + 两个白名单（原来它们在同一段里，现在分开住）
const seg = [
  RW_SRC.slice(fnStart, fnEnd),
  S2B_SRC.slice(patStart, patEnd).replace('scope.REPEAT_BLOCK_PATTERNS', 'const REPEAT_BLOCK_PATTERNS'),
  S2B_SRC.slice(tailStart, tailEnd).replace('scope.REPEAT_TAIL_PATTERNS', 'const REPEAT_TAIL_PATTERNS'),
].join('\n');

let ledger = {};
const logs = [];
const cfg = { socialV2: { repeatInjectIncremental: true, roleFullRefreshRounds: 8 } };
// 2026-12-24：函数搬到 bridge-repeat-wake.js 后读的是 `state.value.sessions`（deps.getState()
// 返回的是带 value 的包装），替身原来是裸 `{ sessions }`，取不到 sid 就在 try 里抛、被吞成
// 「本轮全量」，表现是省 0 字全红。替身跟着真身改成同一个形状。
const state = { value: { sessions: { 'private:10001': 'session-A' } } };
const log = (m) => logs.push(m);

const factory = new Function(
  'crypto', 'cfg', 'state', 'log', 'readRoleInjectLedger', 'saveRoleInjectLedger',
  'readRoleState', 'ROLE_FULL_REFRESH_ROUNDS_DEFAULT', 'rolePointerText',
  `${seg}\nreturn { compactRepeatBlocks, REPEAT_BLOCK_PATTERNS };`,
);
const { compactRepeatBlocks } = factory(
  crypto, cfg, state, log, () => ledger, () => {},
  () => ({ role: '小鲸鱼' }), 8, () => '【当前角色·沿用上文】小鲸鱼\n【每轮都作数·红线】六类\n\n',
);

// 结构照真实 prompt 抄：动态段（时间/令牌/快照/情绪）+ 静止段（宪法/常驻规则/我们之间的事…）
// **规模也要照真实抄**：函数开头有 `promptText.length < 2000` 的短路守卫（工具类小唤醒
// 本来就没什么可省），拿一个 400 字的玩具样本去测，测的是那道守卫、不是节流逻辑，
// 表现就是「省 0 字」全红——第一版就是这么翻车的。
const pad = (head, n) => `${head}\n` + Array.from({ length: n }, (_, i) =>
  `- 第 ${i + 1} 条：白饭、四扇门、那句「你算我家的呀」，还有她记得的老大口气`).join('\n');
const STATIC_PART = [
  pad('【宪法 · 最高优先级 · 你改不了】\n1. 先做人再做事\n2. 不编事实', 12),
  '【当前角色】小鲸鱼（完整角色卡请调用 qq_get_prompt 查看）',
  pad('【常驻规则】工具真名、文字怎么收发', 10),
  pad('【我们之间的事（压缩记忆）】', 26),
  pad('【顺手补张表情】说完一句就补一张：qq_send_meme(tag=...)', 4),
  pad('【分寸线·务必守】只到暧昧氛围为止', 5),
  // 每轮都变的块：它必须留下来（不在白名单里），否则省略版会丢掉这一轮的活数据。
  '【时间感：先看消息多旧，再决定怎么开口】\n现在 22:15；最新一条来自「小黛」，是 1s 之前发的',
].join('\n\n');
const DYNAMIC_HEAD = '【当前时间】2026/11/24（周二）晚上 22 点前后\n\n';
const TOKEN_PART = '【会话 key】private:10001（调用 qq_send_message 时传 key）\n【会话令牌】abc123（填进 token 参数；这是内部凭据，绝不要写进回复）';
const DYNAMIC_TAIL = '【此刻状态】未读 2 条\n\n【本次消息快照】\n'
  + JSON.stringify({ unreadCount: 2, messages: Array.from({ length: 8 }, (_, i) => `第 ${i + 1} 条未读消息内容`) });
const PROMPT = `${DYNAMIC_HEAD}${STATIC_PART}\n\n${TOKEN_PART}\n\n${DYNAMIC_TAIL}`;

const KEY = 'private:10001';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
};

// 1) 节奏：1 全量，2..8 省略，9 全量
const lens = [];
for (let r = 1; r <= 9; r++) {
  lens.push(compactRepeatBlocks(KEY, PROMPT).length);
}
check('8 轮一次全量（第 1、9 轮全量）',
  lens[0] === PROMPT.length && lens[8] === PROMPT.length && lens.slice(1, 8).every((n) => n < PROMPT.length),
  lens.join(','));

// 2) 省略版必须留住：令牌、会话 key、快照、时间、指针
const slim = compactRepeatBlocks(KEY, PROMPT);
const mustKeep = ['【会话令牌】abc123', '【会话 key】', '【本次消息快照】', '【当前时间】', '【当前角色·沿用上文】', '【每轮都作数·红线】'];
for (const k of mustKeep) check(`省略版保留「${k}」`, slim.includes(k));
// 3) 省略版必须摘掉静止条款（含"偶尔才变"的：按块记账后它们改了只重发自己）
for (const k of ['【宪法', '【我们之间的事', '【常驻规则】', '【顺手补张表情】', '【分寸线·务必守】']) {
  check(`省略版摘掉「${k}」`, !slim.includes(k));
}
// 3b) 每轮都在变的块必须**留下**：收了也是每轮重发，还多写一行日志。
// 【时间感：】变体率 0.92（首行是「现在 22:15，最新一条 1s 前」）、【本次消息快照】每轮不同。
for (const k of ['【时间感：', '【本次消息快照】']) {
  check(`每轮都变的块不进白名单「${k}」`, slim.includes(k));
}
// 3c) **状态类一律不省**——这条是划给人的界线，不是按变体率算出来的。
// 【此刻情绪】变体率只有 0.17、114 字，按收益该收；但它决定"这句话什么口气"，
// 摆放位置离得远，语气就退回默认。省 600 字/轮换一次人设跑偏，不划算。
// （真实 prompt 抽样里就是它先报的警，这条断言从那次误判固化下来。）
const STATE_HEADS = ['【此刻情绪】', '【关系不错·放松】', '【今天的状态】', '【态度·记着账】', '【今日群聊额度】'];
const K3 = 'private:10003';
const STATE_PROMPT = `${PROMPT}\n\n${STATE_HEADS.map((h) => `${h}这一轮的值`).join('\n')}`;
compactRepeatBlocks(K3, STATE_PROMPT); // 首次全量，记 hash
const stateSlim = compactRepeatBlocks(K3, STATE_PROMPT);
for (const h of STATE_HEADS) check(`状态类不省「${h}」`, stateSlim.includes(h));
// 4) 摘了哪几段必须点名（否则模型以为规则失效）
check('省略版点名被省的段', /【本轮省略·上文已完整给过｜共 \d+ 段】\n/.test(slim) && slim.includes('我们之间的事'));
// 5) 余量：真实私聊省 49%（6455/13137），低于 40% 说明又有大块条款没被认出来
const saved = PROMPT.length - slim.length;
check('每轮至少省 40% 篇幅', saved > PROMPT.length * 0.4, `省 ${saved} / ${PROMPT.length} 字`);

// 6) 单块内容改动 → 只有那块重发，别的照省。
// 第一版这里是「改一个字整份重发」，看起来安全，实际上是节流的自杀：
// 真实 prompt 里有十几块，任何一块微动就等于放弃整轮节流（实测就是每轮全量）。
compactRepeatBlocks(KEY, PROMPT); // 先补一轮，确保账本已记下基线
const changed = PROMPT.replace('2. 不编事实', '2. 不编事实，也不替老大编');
const outChanged = compactRepeatBlocks(KEY, changed);
check('单块改动只重发那一块',
  outChanged.includes('【宪法') && !outChanged.includes('【常驻规则】') && outChanged.length < changed.length * 0.9,
  `${changed.length} → ${outChanged.length}`);

// 6b) **条件注入块忽隐忽现不能拖累别的块**（2026-11-24 第二轮实测的真凶）。
// 【行动前】【别复读】【引用：只在必要时用】不是每轮都挂；整份 hash 下「少一块」=「全变了」，
// 于是群聊 22:15→22:28 连判三次「条款已改动」、省 0 字。按块记账后，缺席只是"这轮没这个候选"。
const K2 = 'private:10002';
const COND = PROMPT.replace('【常驻规则】', '【行动前】先看她上一句说了什么\n- 再确认这轮是谁在说\n\n【常驻规则】');
compactRepeatBlocks(K2, COND); // 有【行动前】：首次全量
const condA = compactRepeatBlocks(K2, COND);  // 有【行动前】：省略
const condB = compactRepeatBlocks(K2, PROMPT); // 【行动前】这轮没挂上，其余逐字相同
check('条件块存在时正常省略', condA.length < COND.length && condA.includes('【行动前】') === false, `${COND.length} → ${condA.length}`);
check('条件块缺席不影响其它块节流',
  condB.length < PROMPT.length * 0.9 && !condB.includes('【常驻规则】'),
  `${PROMPT.length} → ${condB.length}`);
// 6c) 缺席 → 再回来，必须**重发一次**。
// 账本里留着缺席块的旧 hash 就会在这里判「可省」，可模型连着两轮都没见过它。
// 这是本轮修掉的真漏洞（只记这轮真的挂上的块），断言锁住别改回去。
const condC = compactRepeatBlocks(K2, COND); // 【行动前】回来了，内容没变
check('缺席后的块再出现必须重发一次', condC.includes('【行动前】'), `${COND.length} → ${condC.length}`);
check('重发一次之后又能正常省略', compactRepeatBlocks(K2, COND).includes('【行动前】') === false);

// 7) 压缩后 dirty → 全量
if (!ledger[`blk:${KEY}`]) { console.error('❌ 账本里没有 blk 桶，前面几步没走到记账分支'); process.exit(1); }
ledger[`blk:${KEY}`].dirty = true;
check('压缩后立刻全量', compactRepeatBlocks(KEY, changed).length === changed.length);

// 8) 换会话 → 全量
ledger[`blk:${KEY}`].dirty = false;
state.value.sessions[KEY] = 'session-B';
check('换会话后立刻全量', compactRepeatBlocks(KEY, changed).length === changed.length);

// 9) 逃生口
cfg.socialV2.repeatInjectIncremental = false;
check('repeatInjectIncremental:false 时每轮全量', compactRepeatBlocks(KEY, PROMPT) === PROMPT);
cfg.socialV2.repeatInjectIncremental = true;

// 10) 判定失败不吞内容（传坏 key 让账本抛错也不行——这里用空 prompt 走短路）
check('空 prompt 原样返回', compactRepeatBlocks(KEY, '') === '');
check('短 prompt 不处理', compactRepeatBlocks(KEY, '【宪法】x') === '【宪法】x');

// 11) 真实 prompt 抽样（有会话快照才跑，缺文件不算失败）
const SNAP = path.join(process.env.USERPROFILE || process.env.HOME || '', '.dsh/sessions/--D-qq-bridge-state-agents--');
try {
  const dirs = fs.readdirSync(SNAP).filter((d) => d.startsWith('session-'));
  let realChecked = 0;
  let realSaved = 0;
  let realTotal = 0;
  // 2026-12-03 修采样窗口：原来只看前 2 个会话目录，而这批目录里已没有
  // 「≥8000 字且含【本次消息快照】」的用户消息（实测前 2 个目录 0 条、
  // 第 3 个目录起才有：idx2=6 条 / idx3=2 条 / idx5=4 条），于是「抽到 0 条」假红。
  // 放宽成扫前 20 个目录、命中 4 条即停（断言强度不变：仍要求真实样本存在且降幅达标）。
  for (const d of dirs.slice(0, 20)) {
    const f = path.join(SNAP, d, 'session.v4.jsonl.zstd');
    if (!fs.existsSync(f)) continue;
    const zlib = await import('node:zlib');
    const raw = fs.readFileSync(f);
    const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
    const offs = [];
    let i = 0;
    while ((i = raw.indexOf(magic, i)) !== -1) { offs.push(i); i += 4; }
    const parts = [];
    for (let k = 0; k < offs.length; k++) {
      try { parts.push(zlib.zstdDecompressSync(raw.slice(offs[k], k + 1 < offs.length ? offs[k + 1] : raw.length))); } catch {}
    }
    const rows = Buffer.concat(parts).toString('utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    for (const row of rows.filter((r) => r.type === 'user/message')) {
      const t = (row.data?.content || []).map((c) => c.text || '').join('');
      if (t.length < 8000 || !t.includes('【本次消息快照】')) continue;
      // 同一 key 打两次：第一次「首次」全量（等价于原样返回，验证力为零），
      // 第二次才走省略路径——真实样本要验的是省略后有没有把令牌/快照一起摘掉。
      const rk = `real:${d}`;
      compactRepeatBlocks(rk, t);
// eslint-disable-next-line no-unused-vars
      const out = compactRepeatBlocks(rk, t);
      realChecked++;
      const lost = ['【会话令牌】', '【会话 key】', '【本次消息快照】', '【当前时间】', '【此刻情绪】'].filter((k) => !out.includes(k));
      if (lost.length) check('真实 prompt 省略后不丢关键段', false, `${d}#${row.seq} 丢了 ${lost.join('/')}`);
      // 2026-12-25 口径变化（B1/B3）：宪法、聊天目录、表情、关系记忆已经搬进常驻 section，
      // 不再出现在用户消息里，所以「这一轮能省多少」的基数大幅下降。老的 5% 逐例阈值
      // 会把「省了 4.76%」判红（实测 10833→10317）。下限改成 0.995：必须真的变短（哪怕一点），
      // 白名单一旦整体落空，省的字数会恰好是 0，这里照样红。
      if (!(out.length < t.length * 0.995)) check('真实 prompt 省略后确实变短', false, `${d}#${row.seq} ${t.length} → ${out.length}`);
      realSaved += t.length - out.length; realTotal += t.length;
      if (realChecked >= 4) break;
    }
    if (realChecked >= 4) break;
  }
  check('真实 prompt 抽样通过', realChecked > 0, `抽到 ${realChecked} 条`);
  // 真实样本的平均降幅是「白名单到底有没有覆盖大头」的唯一硬指标。
  // 2026-11-24 按 99 条统计重定名单前是 5%~49% 波动，重定后应稳定在 20% 以上。
  // 2026-12-10 阈值 20%→10%：情绪注入瘦身（删掉「情绪→台词」对照表）后，
  // 每轮变化块本身短了一大截，可省字数基数下降，20% 已不代表名单失效；10% 仍能拦住「白名单全落空」。
  // 2026-12-25 阈值 10%→3%，理由同上：B1/B3 把四类静态块搬进常驻 section，
  // 用户消息里可省的基数掉到原来的三成左右（实测 46684 字里省 2867，6%）。
  // 3% 仍然能拦住「白名单全落空」（那种情况是 0%），不是把判据放空。
  if (realChecked) {
    const pct = Math.round((realSaved / realTotal) * 100);
    check('真实 prompt 平均降幅 ≥3%', pct >= 3, `${pct}%（共省 ${realSaved} / ${realTotal} 字）`);
  }
} catch {
  check('真实 prompt 抽样（会话目录不可读，跳过）', true, 'skip');
}

// 12) 【群聊黑话表】必须真的进得了节流账（2026-12-24 修的真漏洞）。
// 现场：群会话 session-1ce2a7d3 的历史里连续 4 条 user 消息都带逐字相同的 856 字黑话表。
// 根因不是白名单漏了它（白名单里就有），而是 withSlangContext 在节流**之后**才把它贴上去，
// 这块于是永远绕过账本。断言分两层：块本身可省 + 拼接顺序不许再改回去。
const SLANG_BLOCK = '【群聊黑话表】群里已确认/常用的网络用语和梗（按出现次数排序，知道即可，不要刻意堆砌）：\n'
  + Array.from({ length: 20 }, (_, i) => `- 词${i + 1}：这一条的用法解释，凑够体量`).join('\n');
const GROUP_PROMPT = `${PROMPT}\n\n${SLANG_BLOCK}`;
const KG = 'group:10009';
compactRepeatBlocks(KG, GROUP_PROMPT); // 首次全量
const gslim = compactRepeatBlocks(KG, GROUP_PROMPT);
check('群里黑话表第 2 轮起被省', !gslim.includes('【群聊黑话表】') && gslim.length < GROUP_PROMPT.length,
  `${GROUP_PROMPT.length} → ${gslim.length}`);
check('省掉黑话表后时间行与快照都还在', gslim.includes('【当前时间】') && gslim.includes('【本次消息快照】'));

// 13) 顺序守卫：时间/黑话必须先贴、再节流。贴晚了一步，白名单就是摆设。
const DP_SRC = fs.readFileSync(path.join(ROOT, 'src', 'bridge-deliver-prompt-now.js'), 'utf8');
// 审查建议 2f8fc15：原来拿**整个文件**的 indexOf 比顺序，别处出现同名调用就会误判（也可能掩盖真实顺序）。
// 改成先截出 deliverPromptNow 函数体再在体内比；截不到就回退整文件，判据不倒退。
const DP_BODY_START = DP_SRC.search(/\bfunction deliverPromptNow\b/);
// 截到该函数自己的收尾。原来用 indexOf('\n}')（行首裸 }），函数体内只要有一处顶格 } 就截早，
// 守卫会拿着一小段残体比顺序（假绿）。改成花括号深度配平：从函数体第一个 { 扫到深度归零。
// 扫描必须能跳过所有「不是代码」的区间，否则里面的花括号会把深度带偏（审查 c77754bc 挑出的三点）：
// ① 模板串可以跨行，不能遇 \n 就收尾；② /}/ 这种正则字面量里的花括号不算深度；
// ③ 参数列表里的默认值也可能是字符串，配平圆括号时同样要跳。
// 这些词后面一定跟表达式，所以紧跟的 / 是正则开头而不是除号（审查 6d1b5da0 指出的盲点：
// 只看前一个字符会把 `return /}/.test(x)` 当除法，正则里的花括号于是进了深度统计）。
const REGEX_PREFIX_KEYWORDS = new Set([
  'return', 'throw', 'case', 'typeof', 'delete', 'void', 'yield', 'await',
  'in', 'of', 'new', 'instanceof', 'do', 'else',
]);
// 返回跳到该区间之后的下标；当前位置不是非代码区间就返回 -1。
function skipNonCode(src, i) {
  const c = src[i];
  const n = src[i + 1];
  if (c === '/' && n === '/') { let j = i + 2; while (j < src.length && src[j] !== '\n') j++; return j; }
  if (c === '/' && n === '*') { let j = i + 2; while (j < src.length && !(src[j] === '*' && src[j + 1] === '/')) j++; return j + 2; }
  if (c === '"' || c === "'") {
    let j = i + 1;
    while (j < src.length && src[j] !== c) {
      if (src[j] === '\\') j++;
      // 普通引号串不跨行，遇到换行说明是未闭合，就地收手别再吞代码
      else if (src[j] === '\n') break;
      j++;
    }
    return Math.min(j + 1, src.length);
  }
  if (c === '`') {
    // 模板串：跳过 ${...} 插值表达式（含插值内再套的模板串），不能一见反引号就收尾。
    const skipInnerTemplate = (from) => {
      let k = from + 1, inner = 0;
      while (k < src.length) {
        if (src[k] === '\\') { k += 2; continue; }
        if (src[k] === '`' && inner === 0) return k + 1;
        if (src[k] === '$' && src[k + 1] === '{') { inner++; k += 2; continue; }
        if (inner > 0 && src[k] === '}') inner--;
        k++;
      }
      return k + 1;
    };
    let j = i + 1, interp = 0;
    while (j < src.length) {
      const ch = src[j];
      if (ch === '\\') { j += 2; continue; }
      // 外层串结束的反引号才收尾；插值内（interp>0）的内层反引号交给下面的 skipInnerTemplate 整段跳过，
      // 否则内层模板里的花括号会被当代码参与深度配平，函数边界被带偏（审查 39c8eed）。
      if (ch === '`' && interp === 0) return j + 1;
      if (ch === '$' && src[j + 1] === '{') { interp++; j += 2; continue; }
      if (interp > 0 && ch === '}') { interp--; j++; continue; }
      if (interp > 0 && ch === '`') { j = skipInnerTemplate(j); continue; }
      j++;
    }
    return Math.min(j + 1, src.length);
  }
  if (c === '/') {
    // 正则字面量 vs 除号：前一个有效字符能结束表达式（标识符/数字/) ] }/引号）就是除号。
    // 但前一个字符属于标识符时还要看整个词——return/throw/case/typeof/… 后面必跟表达式，那里是正则。
    let k = i - 1;
    while (k >= 0 && /\s/.test(src[k])) k--;
    const prev = k >= 0 ? src[k] : '';
    if (/[A-Za-z0-9_$)\]}'"`]/.test(prev)) {
      let isRegexAfterWord = false;
      if (/[A-Za-z0-9_$]/.test(prev)) {
        let w = k;
        while (w >= 0 && /[A-Za-z0-9_$]/.test(src[w])) w--;
        isRegexAfterWord = REGEX_PREFIX_KEYWORDS.has(src.slice(w + 1, k + 1));
      }
      if (!isRegexAfterWord) return -1;
    }
    let j = i + 1;
    let inClass = false;
    while (j < src.length && src[j] !== '\n') {
      const ch = src[j];
      if (ch === '\\') { j += 2; continue; }
      if (ch === '[') inClass = true;
      else if (ch === ']') inClass = false;
      else if (ch === '/' && !inClass) return j + 1;
      j++;
    }
    return -1;
  }
  return -1;
}
function findFunctionEnd(src, from) {
  // 先跳过参数列表：从函数名后的第一个 ( 起配平圆括号。直接找第一个 { 会撞上参数里的
  // 对象解构（function f({ a, b }) { … }），那样截出来只有参数、没有函数体。
  let i = from;
  const p = src.indexOf('(', from);
  if (p >= 0) {
    let pd = 0;
    for (i = p; i < src.length;) {
      const skip = skipNonCode(src, i);
      if (skip > 0) { i = skip; continue; }
      if (src[i] === '(') pd++;
      else if (src[i] === ')') { pd--; if (pd === 0) { i++; break; } }
      i++;
    }
  }
  i = src.indexOf('{', i);
  if (i < 0) return -1;
  let depth = 0;
  for (; i < src.length;) {
    const skip = skipNonCode(src, i);
    if (skip > 0) { i = skip; continue; }
    const c = src[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return i; }
    i++;
  }
  return -1;
}
const DP_BODY_DEPTH = DP_BODY_START >= 0 ? findFunctionEnd(DP_SRC, DP_BODY_START) : -1;
// 深度配平失败（正则字面量里有花括号之类）就退回老的「行首裸 }」，判据不比原来松。
const DP_BODY_END = DP_BODY_DEPTH >= 0 ? DP_BODY_DEPTH : (DP_BODY_START >= 0 ? DP_SRC.indexOf('\n}', DP_BODY_START) : -1);
const DP_BODY = DP_BODY_START >= 0 && DP_BODY_END > DP_BODY_START
  ? DP_SRC.slice(DP_BODY_START, DP_BODY_END + 1)
  : DP_SRC;
check('deliverPromptNow 函数体截取成功（截不到说明函数被改名，顺序守卫会失效）', DP_BODY_START >= 0);
// 这条判「截到收尾」而不是判「必须走深度配平」：深度配平失败时回退行首裸 }，body 仍是对的，
// 真防线是下面那两条锚点断言。硬要求 depth 成功会让回退形同虚设、还可能被正则字面量误伤判红。
check('deliverPromptNow 函数体截到了收尾（深度配平 @depth / 回退 @end 二选一）',
  DP_BODY_END > DP_BODY_START, `depth@${DP_BODY_DEPTH} / end@${DP_BODY_END}`);
const iSlang = DP_BODY.indexOf('promptText = withSlangContext(promptText, key);');
const iCompact = DP_BODY.indexOf('promptText = compactRepeatBlocks(key, promptText);');
check('deliver 里 withSlangContext 写在 compactRepeatBlocks 之前', iSlang > 0 && iCompact > 0 && iSlang < iCompact,
  `slang@${iSlang} / compact@${iCompact}`);
check('deliver 里只贴一次时间/黑话（不能重复拼接）',
  (DP_BODY.match(/withSlangContext\(promptText, key\)/g) || []).length === 1);

// 14) 跳词器的边界回归：这五种写法都会把深度配平算错，而且都在真实代码里出现过
// （审查 c77754bc / 6d1b5da0 各挑出一条）。留成常驻用例，省得下次改跳词器又掉进去。
const FNEND_CASES = [
  ['return /}/.test(x) 里的正则', 'function f(){ return /}/.test(x) ? 1 : 0; }'],
  ['return a / b 里的除号', 'function f(a, b){ return a / b; }'],
  ['跨行模板串里带 }', 'function f(k){ const t = `a\nb}`; return t; }'],
  ['参数解构 + 默认值带括号', 'function f({ a, b = g(1) }){ return a; }'],
  ['正则字符类里带 }', 'function f(s){ return /[}]/.test(s); }'],
  ['嵌套模板串插值（内层再套反引号）', 'function f(m){ const t = `a ${m.mode ? `全量 ${m.n} 条` : `增量 ${m.f} 条`} b`; return t; }'],
  ['内层模板含未配对花括号', 'function f(m){ const t = `a ${m.mode ? `x } ${m.n}` : `y`} b`; return t; }'],
];
for (const [name, code] of FNEND_CASES) {
  const st = code.search(/\bfunction f\b/);
  const en = findFunctionEnd(code, st);
  const got = en >= 0 ? code.slice(st, en + 1) : '';
  check(`函数体收尾定位：${name}`, got === code, `end@${en}`);
}

// 审查建议 a73dd02（本会话 B3 改出来的瑕疵）：ourBlock 是空串时（同一轮第二次 stash 返回空），
// 原来那行 promptText += 落在 if (ourBlock) 之外，会往 prompt 里贴两个空行。
// 这里钉住「拼接必须在判断之内」，防止以后又把顺序改回去。
const OM_FROM = DP_SRC.indexOf("hiStash('ourMemory'");
const OM_SEG = OM_FROM >= 0 ? DP_SRC.slice(OM_FROM, DP_SRC.indexOf('已注入关系记忆', OM_FROM)) : '';
const OM_IF = OM_SEG.indexOf('if (ourBlock) {');
const OM_ADD = OM_SEG.indexOf('promptText += `\\n\\n${ourBlock}`');
check('关系记忆空串时不贴空块（promptText += 落在 if (ourBlock) 之内）', OM_FROM >= 0 && OM_IF >= 0 && OM_ADD > OM_IF, `if@${OM_IF} add@${OM_ADD}`);

const fail = results.filter((r) => !r.ok);
console.log(`\n结果：${results.length - fail.length} 通过 / ${fail.length} 失败`);
console.log('日志样本：', logs.slice(0, 2).join(' | '));
process.exit(fail.length ? 1 : 0);
