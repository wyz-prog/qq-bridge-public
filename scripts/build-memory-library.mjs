#!/usr/bin/env node
/**
 * build-memory-library.mjs — 把 580 个 DSH 会话「按当事人」分库沉淀进记忆库。
 *
 * 设计（2026-11-04，老大要求）：
 *   1. 有关谁的记忆，就放进有关谁的记忆库 —— 按会话里出现的 QQ key（private:/group:）判定当事人。
 *   2. 记忆库分开不要串 —— 每个人/每个实体一个独立 .md，互不混入。
 *   3. 只检索+摘要，不删不改任何会话文件（清理是后续独立步骤）。
 *
 * 当事人识别：
 *   - 从 social-v2.json 的 recentMessages 取每个 key 的对方昵称（最常见非"我"发信人）。
 *   - group:<群号>（取 config.json 的 autonomous.social.groupId）已知为「肥鱼群」（关系记忆已证）。
 *   - 取不到昵称的私聊 → 透明标注「私聊·{QQ号}」，不编造。
 *   - 无 QQ key 的会话按 cwd/preset 归类：工作/自我、小吉的家、语言学习、大厅、系统探针。
 *
 * 输出：
 *   state/memory-library/INDEX.md              总索引（按人分组，每条会话一行）
 *   state/memory-library/people/<人>.md         每人的专属记忆库（子会话小节 + 摘要 + 摘录 + 主题）
 *   state/memory-library/_self.md               老大自身 / 工作
 *   state/memory-library/_home.md               小吉的家 / room
 *   state/memory-library/_slang.md              语言学习（slang-agent）
 *   state/memory-library/_lobby.md              大厅
 *   state/memory-library/_system.md             系统 / 探针 / 委托审查等内部会话
 *   state/memory-library/keywords-index.md      主题标签 → 会话 检索表
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import os from 'node:os';

const SESSIONS_ROOT = path.join(os.homedir(), '.dsh', 'sessions');
const STATE = path.join('D:', path.sep, 'qq-bridge', 'state');
const OUT_DIR = path.join(STATE, 'memory-library');
const SOCIAL = path.join(STATE, 'social-v2.json');
// 号不写死（2026-13 出口闸）：真值在 config.json（不进 git/镜像）。
const CONFIG = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(path.dirname(STATE), 'config.json'), 'utf8'));
  } catch {
    return {};
  }
})();
const GROUP_ID = String(CONFIG?.autonomous?.social?.groupId || '');
// 只给工具脚本直读的键搬到 config-tools.json（loadConfig 不认它们，留在 config.json 会被 L2 判 FAIL）
const TOOLS_CFG = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(path.dirname(STATE), 'config-tools.json'), 'utf8'));
  } catch {
    return {};
  }
})();
const LIB_CROSS = TOOLS_CFG?.libraryCross || CONFIG?.libraryCross || {};
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

const argv = process.argv.slice(2);
const LIMIT = Number((argv.find((a) => a.startsWith('--limit=')) || '').slice(8)) || 0;

// ── 工具 ────────────────────────────────────────────────────────────────────
function readZstdFrames(file) {
  const buf = fs.readFileSync(file);
  const cuts = [];
  let i = 0;
  while ((i = buf.indexOf(MAGIC, i)) !== -1) { cuts.push(i); i += 4; }
  if (!cuts.length) return '';
  let text = '';
  for (let k = 0; k < cuts.length; k += 1) {
    const seg = buf.subarray(cuts[k], k + 1 < cuts.length ? cuts[k + 1] : buf.length);
    try { text += zlib.zstdDecompressSync(seg).toString('utf8'); } catch { /* 单帧坏不影响其它 */ }
  }
  return text;
}
const flatText = (v) => {
  if (!v) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map((p) => (typeof p === 'string' ? p : p && p.type === 'text' ? p.text : '')).filter(Boolean).join('\n');
  if (v && typeof v.text === 'string') return v.text;
  return '';
};
const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };

// ── 当事人昵称表（QQ key → 名字） ────────────────────────────────────────────
function buildNameMap() {
  const map = {};
  if (fs.existsSync(SOCIAL)) {
    try {
      const j = JSON.parse(fs.readFileSync(SOCIAL, 'utf8'));
      const conv = j.conversations || {};
      for (const key of Object.keys(conv)) {
        if (key.startsWith('group:')) continue; // 群聊按群名归类，不取成员昵称
        const rms = conv[key].recentMessages || [];
        const freq = {};
        for (const m of rms) {
          const s = m.sender || m.senderName || m.nickname || m.name;
          if (!s) continue;
          if (s === '我' || s === '私聊' || s === '群' || /^\d+$/.test(String(s))) continue;
          freq[s] = (freq[s] || 0) + 1;
        }
        const top = Object.entries(freq).sort((a, b) => b[1] - a[1])[0];
        if (top) map[key] = top[0];
      }
    } catch { /* ignore */ }
  }
  // 已知群名（关系记忆已证）
  if (GROUP_ID && !map[`group:${GROUP_ID}`]) map[`group:${GROUP_ID}`] = '肥鱼群';
  // 兜底：无昵称 → 透明标注
  for (const key of Object.keys(map)) { /* keep */ }
  return map;
}
const NAME_MAP = buildNameMap();
const GROUP_NAMES = GROUP_ID ? { [GROUP_ID]: '肥鱼群' } : {};
const keyToName = (k) => {
  if (k.startsWith('group:')) return GROUP_NAMES[k.slice(6)] || `群·${k.slice(6)}`;
  return NAME_MAP[k] || `私聊·${k.slice(8)}`;
};

// ── 主题关键词字典 ───────────────────────────────────────────────────────────
const TOPIC_DICT = {
  '模型链/降级': ['模型链', '降级', '升档', '升挡', '切换模型', 'modelChain', '配额', '限流', '隔离', '探针'],
  '压缩/上下文': ['压缩', '上下文', 'compaction', '1261', '截断', '摘要模型', '溢出', 'token'],
  '令牌/鉴权': ['令牌', 'token', '鉴权', '未授权', '401', 'agentToken', '失效'],
  '失忆/记忆': ['失忆', '记忆', 'carryOver', '退役', 'retire', '会话令牌', '断片'],
  '闹钟/定时': ['闹钟', '定时', 'plan_next', '重规划', '循环', '死循环', '熔断', 'loop-guard'],
  '白饭/吃饭': ['白饭', '吃饭', '吃！', '请客', '两碗'],
  '门/关系': ['门', '你算我家的', '我们之间', '命名', '喆'],
  '肥鱼群': ['肥鱼群', '肥鱼', '李舒然', '寒芜', '汐汐', '白衣', '竹家'],
  '游泳/健身': ['游泳', '健身', '劝', '下午去'],
  '表情/图片/语音': ['表情', '图片', '语音', '[图片]', '[语音]', '识图', '视觉'],
  '工作/实习': ['实习', '工作', '简历', '面试', '小米', '伊利', '销售'],
  'SQL/数据': ['SQL', 'Stata', '回归', '计量', '数据库', '查询'],
  '吐槽/情绪': ['废物', '骂', '生气', '烦', '累', '想', '难过', '开心'],
};
function topicTags(text) {
  const tags = [];
  const low = text.toLowerCase();
  for (const [tag, kws] of Object.entries(TOPIC_DICT)) {
    if (kws.some((kw) => low.includes(kw.toLowerCase()))) tags.push(tag);
  }
  return tags;
}

// 判断一条 user/message 是不是「真实对话」而非系统快照 / 每轮注入的宪法·历史 dump
const isSystemNoise = (t) =>
  /\[dsh-mnemon|Current runtime context|Bounded completed checkpoint|runtime-context|supersedes earlier/i.test(t) ||
  /宪法|这是我们最近的聊天记录|当前时间|重点看最近|每行一轮|role 为 user|你改不了|管理员手写|最高优先级|\[assistant\/message; checkpoint/i.test(t) ||
  /\[model changed/i.test(t) ||
  /MNEMON RUNTIME MEMORY SNAPSHOT/i.test(t) ||
  /^\s*continue\s*$/i.test(t) ||
  // loop-guard / 工具 block 反馈：被当成 user 消息塞进历史，实为系统提示
  /repeating the exact same tool call|Repeated tool call detected|Carefully analyze the previous result|blocked by loop-guard|loop-guard|consecutive|identical arguments|mnemon_subagent_result/i.test(t);

// 清洗标题：系统注入的「【当前时间】…」「[dsh-mnemon…」等不算真标题
const isTitleNoise = (t) =>
  /^(【当前时间】|\[dsh-mnemon|runtime context|system\/message|Bounded)/i.test(t) || /宪法|当前时间|这是我们最近的聊天记录/.test(t);
const cleanTitle = (raw, person, createdLocal) => {
  const t = clip(raw || '', 80);
  if (!t || isTitleNoise(t)) {
    const d = (createdLocal || '').slice(0, 10);
    return `${person} · ${d || '未知日期'}`;
  }
  return t;
};

// 从一段「已反转义」的文本里抽真实对话：块形如 {"session":...,"messages":[{role,content}]}
// role:user = 老大说的话；role:小吉 = 她自己说的话。dump 为「从新到旧」，首条即最近一轮。
// 注意：原始会话文件里 dump 是被 JSON 转义存储的，必须先从「已 parse 的事件内容」里抽（内容是反转义的）。
function extractDumpMessages(text) {
  const out = [];
  let i = 0;
  while ((i = text.indexOf('{"session":', i)) !== -1) {
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let j = i; j < text.length; j += 1) {
      const c = text[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else if (c === '"') inStr = true;
      else if (c === '{') depth += 1;
      else if (c === '}') { depth -= 1; if (depth === 0) { end = j; break; } }
    }
    if (end === -1) break;
    const block = text.slice(i, end + 1);
    try {
      const obj = JSON.parse(block);
      for (const m of obj.messages || []) {
        if (m && typeof m.content === 'string' && m.role) {
          out.push({ role: m.role, text: m.content.replace(/\s+/g, ' ').trim() });
        }
      }
    } catch { /* 块坏跳过 */ }
    i = end + 1;
  }
  return out; // 保持出现顺序（最新 dump 在前、dump 内最新在前）
}

// 交叉关联：某段记忆若提到了其他「有独立库的人/群」，要串起来（不混入对方库，但做关联标注）。
// 仅对拥有独立记忆库的目标做关联，避免把群成员等噪音也算进来；小吉是本体自身，不作为关联目标。
// 跨库关联锚点。注意：肥鱼群「只有小吉是老大的」，群里其他「鱼」（大肥鱼/一尾/李舒然…）是不同人，
// 不能因都叫鱼就当同一人串库；故肥鱼群只认「群身份」（群号/群名），不认成员昵称。
const CROSS = [
  { person: '大叔', names: ['大叔'], keys: LIB_CROSS['大叔'] || [] },
  { person: '梧桐片月', names: ['梧桐片月'], keys: LIB_CROSS['梧桐片月'] || [] },
  { person: '肥鱼群', names: ['肥鱼群', '大善人的养鱼群'], keys: LIB_CROSS['肥鱼群'] || [] },
  { person: 'RiverStyx', names: ['RiverStyx'], keys: [] },
];
function findRelated(text, primaryPerson) {
  const low = text.toLowerCase();
  const rel = new Set();
  for (const c of CROSS) {
    if (c.person === primaryPerson) continue;
    const hit = c.keys.some((k) => text.includes(k)) || c.names.some((n) => low.includes(n.toLowerCase()));
    if (hit) rel.add(c.person);
  }
  return [...rel];
}

// ── 遍历会话 ─────────────────────────────────────────────────────────────────
function walkGroups() {
  const out = [];
  for (const name of fs.readdirSync(SESSIONS_ROOT)) {
    const dir = path.join(SESSIONS_ROOT, name);
    let st; try { st = fs.statSync(dir); } catch { continue; }
    if (!st.isDirectory()) continue;
    for (const sub of fs.readdirSync(dir)) {
      const f = path.join(dir, sub, 'session.v4.jsonl.zstd');
      if (fs.existsSync(f)) out.push({ group: name.replace(/^--|--$/g, ''), sessionDir: sub, file: f });
    }
  }
  return out;
}

const targets = walkGroups();
const use = LIMIT > 0 ? targets.slice(0, LIMIT) : targets;
console.log(`[memlib] 待处理 ${use.length} 个会话`);

const sessions = [];
let done = 0;
for (const t of use) {
  done += 1;
  if (done % 50 === 0) console.log(`[memlib] ${done}/${use.length}…`);
  let text = '';
  try { text = readZstdFrames(t.file); } catch { continue; }
  if (!text) continue;

  const evts = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { evts.push(JSON.parse(line)); } catch { /* 坏行 */ }
  }
  const head = evts.find((e) => e.type === 'session');
  const titleEvt = evts.find((e) => e.type === 'session/title');
  const sums = evts.filter((e) => e.type === 'compaction/summary').map((e) => flatText(e?.data?.summary)).filter(Boolean);
  const asst = evts.filter((e) => e.type === 'assistant/message').map((e) => flatText(e?.data?.content)).filter(Boolean);
  const userReal = evts.filter((e) => e.type === 'user/message').map((e) => flatText(e?.data?.content)).filter((t) => t && !isSystemNoise(t));
  // 真实对话（role:user=老大 / role:小吉=她）：从「已反转义」的 user/message 内容里抽 dump，跨事件去重
  const dumpSeen = new Set();
  const dump = [];
  for (const e of evts) {
    if (e.type !== 'user/message') continue;
    const c = flatText(e?.data?.content);
    if (!c) continue;
    for (const m of extractDumpMessages(c)) {
      const key = m.role + '|' + m.text.slice(0, 60);
      if (dumpSeen.has(key)) continue;
      dumpSeen.add(key);
      dump.push(m);
    }
  }

  // 抽取 QQ key 出现次数（private:/group:）
  const keyHits = {};
  for (const m of text.matchAll(/private:\d+|group:\d+/g)) {
    const k = m[0];
    // 排除本机账号自身的“我”视角 key（登录号见 config.json 的 ownerQQ，作为“我”出现在很多会话，不强行认人）
    keyHits[k] = (keyHits[k] || 0) + 1;
  }
  // 当事人 = 出现最多的 QQ key（所有 private:/group: 都是「对方」会话键，登录号本身不单独成键）
  const ranked = Object.entries(keyHits).sort((a, b) => b[1] - a[1]);
  let primaryKey = ranked[0] ? ranked[0][0] : null;
  // 归属护栏（2026-11-05）：primaryKey 是按「会话正文里出现最多的 QQ key」猜出来的。
  // 纯系统/空会话里碰巧反复引用某个号，就会被错归到那个人的分库 —— RiverStyx
  // 的空壳串进 private:<qq-id> 就是这么来的。没有任何实质内容的会话一律不认人，
  // 让它落到 _system/_self，不进任何会话分库；有压缩摘要/正文/回复的会话照旧保留。
  if (primaryKey && !sums.length && !asst.length && !userReal.length && !dump.length) primaryKey = null;

  // 抽取对方发来的 QQ 消息（tool/result 里的 info.text + info.sender）
  const incoming = [];
  for (const m of text.matchAll(/\{[^{}]*"info"\s*:\s*\{[^{}]*"sender"\s*:\s*"(\d+)"[^{}]*"text"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
    incoming.push({ sender: m[1], text: m[2].replace(/\\"/g, '"').slice(0, 200) });
  }

  const lastActivity = evts.reduce((mx, e) => Math.max(mx, e.time || e.createdAt || 0), head?.createdAt || 0);
  const nUser = evts.filter((e) => e.type === 'user/message').length;
  const nAsst = asst.length;
  const nTool = evts.filter((e) => e.type === 'tool/call').length;

  // 当事人归类
  let person;
  if (primaryKey) {
    person = keyToName(primaryKey);
  } else {
    const cwd = head?.cwd || '';
    const preset = head?.agentPreset || '';
    if (/slang/.test(preset) || /slang-agent/.test(t.group)) person = '_slang(语言学习)';
    else if (/worlds\/default\/room/.test(cwd) || /room/.test(t.group)) person = '_home(小吉的家)';
    else if (/lobby/.test(t.group)) person = '_lobby(大厅)';
    else if (/Temp|probe|self-test/.test(t.group)) person = '_system(探针/临时)';
    else if (/Documents|DSH-workspace|DSH-test|qq-bridge(?!.*state)/.test(cwd) || /deepseek-harness|DSH-workspace|DSH-test/.test(t.group)) person = '_self(工作/自我)';
    else if (/state\/agents/.test(cwd) || /qq-chat/.test(preset)) person = '_self(工作/自我)'; // 无 key 的 QQ 会话兜底归自我桶（避免串入他人）
    else person = '_system(未归类)';
  }

  // 内容摘要（essence）：优先压缩摘要 → 其次 dump 真实对话 → 再次原始真实消息
  let essence;
  if (sums.length) essence = sums.join('\n---\n');
  else {
    const bits = [];
    if (dump.length) bits.push('近期对话：' + dump.slice(0, 6).map((m) => `${m.role === 'user' ? '老大' : '小吉'}：${clip(m.text, 120)}`).join(' ｜ '));
    else if (userReal.length) bits.push('来消息：' + userReal.slice(-3).map((x) => clip(x, 150)).join(' / '));
    if (incoming.length && !dump.length) bits.push('对方来消息：' + incoming.slice(0, 3).map((x) => x.text).join(' / '));
    if (asst.length) bits.push('她回：' + asst.slice(0, 2).map((x) => clip(x, 120)).join(' / '));
    essence = bits.join(' ｜ ') || '（无可见正文，多为系统/空会话）';
  }

  // 摘录（检索用）：真实对话 + 对方来消息 + 她回
  const excerpt = [
    ...dump.slice(0, 4).map((m) => `· [${m.role === 'user' ? '老大' : '小吉'}] ${clip(m.text, 140)}`),
    ...incoming.slice(0, 4).map((x) => `· [对方] ${clip(x.text, 140)}`),
    ...asst.slice(0, 3).map((x) => `· [她] ${clip(x, 140)}`),
  ].join('\n');

  // 关联人物（跨库串联，不混入对方库）
  const related = findRelated(text, person);

  const contentForTopic = essence + ' ' + incoming.map((x) => x.text).join(' ') + ' ' + asst.slice(0, 5).join(' ');
  const tags = topicTags(contentForTopic);

  const bytes = fs.statSync(t.file).size;
  const msgs = nUser + nAsst;
  const tier = (msgs >= 20 || bytes > 500 * 1024 || sums.length) ? 'T1' : msgs > 3 ? 'T2' : 'T3';
  const createdLocal = head?.createdAt ? new Date(head?.createdAt).toLocaleString('zh-CN') : '';

  sessions.push({
    id: head?.id || t.sessionDir,
    group: t.group,
    dir: t.sessionDir,
    person,
    primaryKey,
    title: cleanTitle(titleEvt?.data?.title, person, createdLocal),
    createdAt: head?.createdAt || 0,
    createdLocal,
    lastActivity,
    lastLocal: lastActivity ? new Date(lastActivity).toLocaleString('zh-CN') : '',
    nUser, nAsst, nTool, bytes, msgs, tier, tags, related,
    essence: clip(essence, 1200),
    excerpt: clip(excerpt, 800),
  });
}

// ── 分桶 ─────────────────────────────────────────────────────────────────────
const buckets = new Map();
for (const s of sessions) {
  if (!buckets.has(s.person)) buckets.set(s.person, []);
  buckets.get(s.person).push(s);
}
// 排序：每个桶内按最后活动倒序
for (const arr of buckets.values()) arr.sort((a, b) => b.lastActivity - a.lastActivity);

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(path.join(OUT_DIR, 'people'), { recursive: true });

const slug = (p) => p.replace(/[^\w一-龥-]/g, '_').slice(0, 40);
const fmtSize = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + 'MB' : (b / 1024).toFixed(0) + 'KB');

// ── 总索引 ───────────────────────────────────────────────────────────────────
{
  const lines = [
    '# 记忆库总索引（按当事人分库）',
    '',
    '> 由 ' + sessions.length + ' 个 DSH 会话自动检索摘要生成 · ' + new Date().toLocaleString('zh-CN'),
    '> 每个人的记忆在 people/<人名>.md；系统/自我类见下方独立文件。',
    '',
  ];
  const ordered = [...buckets.entries()].sort((a, b) => b[1].length - a[1].length);
  for (const [person, arr] of ordered) {
    const f = person.startsWith('_') ? `${person.slice(1).replace(/[^\w一-龥-]/g, '_')}.md` : `people/${slug(person)}.md`;
    lines.push(`## ${person} （${arr.length} 个会话）`, '');
    lines.push(`详情 → \`${f}\``);
    lines.push('');
    lines.push('| 层级 | 标题 | 期间 | 消息 | 体量 | 主题 |');
    lines.push('|---|---|---|---|---|---|');
    for (const s of arr) {
      lines.push(`| ${s.tier} | ${s.title} | ${s.lastLocal || s.createdLocal || '?'} | ${s.msgs} | ${fmtSize(s.bytes)} | ${(s.tags.join(' ')) || '-'} |`);
    }
    lines.push('');
  }
  fs.writeFileSync(path.join(OUT_DIR, 'INDEX.md'), lines.join('\n') + '\n', 'utf8');
}

// ── 每桶文件 ─────────────────────────────────────────────────────────────────
for (const [person, arr] of buckets.entries()) {
  const isPeople = !person.startsWith('_');
  const file = isPeople
    ? path.join(OUT_DIR, 'people', slug(person) + '.md')
    : path.join(OUT_DIR, person.slice(1).replace(/[^\w一-龥-]/g, '_') + '.md');
  const lines = [`# ${person} 的记忆库`, '', `> 自动检索摘要 · ${arr.length} 个会话 · 生成于 ${new Date().toLocaleString('zh-CN')}`, '> 仅沉淀，未改动任何原始会话文件。', ''];
  for (const s of arr) {
    lines.push(`## ${s.title}  \`[${s.tier}]\``, '');
    lines.push(`- 会话ID: \`${s.id}\``);
    lines.push(`- 期间: ${s.createdLocal || '?'} → ${s.lastLocal || '?'}`);
    lines.push(`- 消息量: ${s.msgs}（用户${s.nUser}/助手${s.nAsst}/工具${s.nTool}） · 体量: ${fmtSize(s.bytes)}`);
    lines.push(`- 来源桶: ${s.group}` + (s.primaryKey ? ` · QQ: ${s.primaryKey}` : ''));
    if (s.tags.length) lines.push(`- 主题: ${s.tags.map((t) => '#' + t).join(' ')}`);
    if (s.related && s.related.length) lines.push(`- 关联人物（串）: ${s.related.map((r) => '→' + r).join(' ')}`);
    lines.push('');
    lines.push('**内容摘要**');
    lines.push('');
    lines.push(s.essence);
    lines.push('');
    if (s.excerpt) {
      lines.push('**检索摘录**');
      lines.push('');
      lines.push(s.excerpt);
      lines.push('');
    }
    lines.push('---', '');
  }
  fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8');
}

// ── 主题检索表 ───────────────────────────────────────────────────────────────
{
  const byTopic = new Map();
  for (const s of sessions) for (const tag of s.tags) {
    if (!byTopic.has(tag)) byTopic.set(tag, []);
    byTopic.get(tag).push(s);
  }
  const lines = ['# 主题检索表', '', '> 主题标签 → 会话（按消息量倒序），便于按需回查。', ''];
  for (const [tag, arr] of [...byTopic.entries()].sort((a, b) => b[1].length - a[1].length)) {
    lines.push(`## #${tag} （${arr.length}）`, '');
    for (const s of arr.sort((a, b) => b.msgs - a.msgs).slice(0, 30)) {
      lines.push(`- ${s.person} · ${s.title} · ${s.msgs}条 · ${s.lastLocal || '?'} · \`${s.id}\``);
    }
    lines.push('');
  }
  fs.writeFileSync(path.join(OUT_DIR, 'keywords-index.md'), lines.join('\n') + '\n', 'utf8');
}

// ── 跨库关联索引（串） ───────────────────────────────────────────────────────
{
  const targets = ['大叔', '梧桐片月', '肥鱼群', 'RiverStyx'];
  const lines = ['# 跨库关联索引（串）', '', '> 某段记忆提到其他有独立库的人/群时，在此串起来（不混入对方库，仅做关联）。', ''];
  for (const tgt of targets) {
    const refs = sessions.filter((s) => s.related && s.related.includes(tgt));
    if (!refs.length) continue;
    lines.push(`## → ${tgt} （${refs.length} 处提及）`, '');
    for (const s of refs.sort((a, b) => b.lastActivity - a.lastActivity)) {
      lines.push(`- 【${s.person}】${s.title} · ${s.lastLocal || '?'} · \`${s.id}\``);
    }
    lines.push('');
  }
  fs.writeFileSync(path.join(OUT_DIR, 'cross-ref.md'), lines.join('\n') + '\n', 'utf8');
}

// ── 按 key 检索索引（供 bridge 实时注入） ────────────────────────────────────
// bridge 的 buildWakePromptV2 根据会话 key（private:xxx / group:xxx）查这个文件，
// 取该窗口下所有会话的精简摘要，作为「长期记忆库」背景注入，让小吉能回查沉淀记忆。
{
  // 白名单准入（2026-11-05）：摘出 allow 的会话，记忆库也不该再保存/注入。
  // 与 bridge.js 的 loadSocialV2State 加载层准入同口径 —— 否则每次重跑生成脚本，
  // 已摘除的号又会以「私聊·XXXX」分库回到 by-key.json（本轮实测复现过一次）。
  let allowKeys = null;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.resolve(STATE, '..', 'config.json'), 'utf8'));
    allowKeys = new Set([
      ...(Array.isArray(cfg.allow?.private) ? cfg.allow.private.map((n) => `private:${n}`) : []),
      ...(Array.isArray(cfg.allow?.groups) ? cfg.allow.groups.map((n) => `group:${n}`) : []),
    ]);
    if (cfg.ownerQQ) allowKeys.add(`private:${cfg.ownerQQ}`);
  } catch { allowKeys = null; } // 读不到配置就不拦，保持旧行为（只影响记忆库，不涉及安全）
  const byKey = {};
  for (const s of sessions) {
    if (!s.primaryKey) continue;
    if (allowKeys && !allowKeys.has(s.primaryKey)) continue;
    // 2026-11-05 修「记忆串台 + 注入泄漏」：无实质正文的系统/空会话此前也被塞进
    // 某个 key 的分库，注入出来就是「· RiverStyx ·（无可见正文，多为系统/空会话）」
    // 这种莫名其妙的一行，还把 700 字注入额度占满。噪声摘要不写进 by-key.json
    // （仍保留在 people/*.md 里备查，不丢历史）。
    const essence = String(s.essence || '').trim();
    if (!essence || /无可见正文|多为系统.空会话/.test(essence)) continue;
    // 2026-11-07：date 改用「最后一次活动」而不是「会话创建」——
    // 注入端按 date 判断新旧，用创建时间会把一个聊到今天的会话当成十天前的旧事。
    // createdAt 另存一份备查，不丢原始信息。
    (byKey[s.primaryKey] ||= []).push({
      title: s.title || '',
      date: s.lastLocal || s.createdLocal || '',
      createdAt: s.createdLocal || '',
      person: s.person || '',
      essence: essence.slice(0, 220),
      tags: s.tags || [],
    });
  }
  // 2026-11-07 修「有时候会发送很早以前的会话处理回复」：
  // 旧版按抽取顺序追加，实测群聊数组头四条是 10/30、10/30、10/30、10/25；
  // bridge 注入端从头取到 700 字就停，于是每轮提示词里最先看到的是十天前的摘要。
  // 这里按时间倒序 + 剔除「系统注入被当正文」的脏摘要 + 每 key 限条数，
  // 让注入端即使不加时间窗，拿到的也是最近的几条。
  // 全量历史仍在 people/*.md 与 cross-ref.md 里，不丢。
  // 质量闸：会话摘要里混着三类不能当记忆的东西 ——
  //   ① 系统注入（system-reminder / MNEMON）被当成正文抄进来；
  //   ② 「## Primary Request and Intent」这种任务模板，反复注入等于每轮提醒她演人设；
  //   ③ 英文内部独白（实测「The 23:00 review turn. Write the diary…」），
  //      注进去她会跟着说英文、说思考过程。
  // 全量历史仍在 people/*.md 与 cross-ref.md，这里只闸住「要进提示词的那一份」。
  const isUsableEssence = (raw) => {
    const s = String(raw || '').trim();
    if (!s) return false;
    if (/无可见正文|多为系统.空会话/.test(s)) return false;
    if (/<system-reminder|\[MNEMON\]|MNEMON RUNTIME MEMORY SNAPSHOT/i.test(s)) return false;
    if (/Primary Request and Intent|Bounded completed checkpoint|runtime-context/i.test(s)) return false;
    if (/^(?:我需要|我要|我先|让我|好的，我需要)/.test(s)) return false;
    const zh = (s.match(/[\u4e00-\u9fa5]/g) || []).length;
    const ratio = zh / Math.max(1, s.replace(/\s/g, '').length);
    return ratio >= 0.25; // 中文不足四分之一 = 英文思考文本，不进提示词
  };
  const RECALL_ENTRIES_PER_KEY = 24;
  const entryAt = (e) => {
    const t = Date.parse(String(e?.date || '').replace(/\//g, '-'));
    return Number.isFinite(t) ? t : 0;
  };
  let droppedKeep = 0;
  for (const k of Object.keys(byKey)) {
    const before = byKey[k].length;
    const seen = new Set();
    byKey[k] = byKey[k]
      .filter((e) => isUsableEssence(e.essence))
      .sort((a, b) => entryAt(b) - entryAt(a))
      // 同一段摘要会被多个会话重复抽到（实测一条「人格卡」重复 6 次），
      // 不去重的话 700 字额度会被同一件事占满。按正文前 80 字做指纹。
      .filter((e) => {
        const sig = String(e.essence || '').replace(/\s+/g, ' ').slice(0, 80);
        if (seen.has(sig)) return false;
        seen.add(sig);
        return true;
      })
      .slice(0, RECALL_ENTRIES_PER_KEY);
    droppedKeep += before - byKey[k].length;
  }
  if (droppedKeep) console.log(`by-key.json：剔除低质/重复/超限 ${droppedKeep} 条`);
  fs.writeFileSync(path.join(OUT_DIR, 'by-key.json'), JSON.stringify(byKey, null, 1) + '\n', 'utf8');
  console.log(`by-key.json：${Object.keys(byKey).length} 个 key 建索引`);
}

// ── 汇报 ─────────────────────────────────────────────────────────────────────
console.log('\n══ 记忆库分桶 ═══════════════════════════════════════');
for (const [person, arr] of [...buckets.entries()].sort((a, b) => b[1].length - a[1].length)) {
  console.log(String(arr.length).padStart(5), person);
}
console.log(`\n合计 ${sessions.length} 个会话 → ${OUT_DIR}`);
console.log('文件：INDEX.md / keywords-index.md / people/*.md / _self _home _slang _lobby _system .md');
