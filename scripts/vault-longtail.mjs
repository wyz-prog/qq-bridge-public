// 长尾记忆搬家：把「贴着当下已经没用、但以后可能有用」的记忆从每轮注入区
// 搬进记忆空间（mnemon store），让她需要时自己翻，而不是每次唤醒都带着。
//
// 为什么要有这一步：轻量记忆（activeTopics / memberImpressions / pendingThoughts）
// 每一轮都会被塞进唤醒 prompt。它适合放「这一两天还在进行的事」，放久了就是纯成本：
// 话题早结束了、印象早淡了，却还在每次 4k 字的 prompt 里占位。
//
// 判据（都可调，见下）：
//   · 话题：超过 topicMaxAgeDays 没被提起
//   · 印象：strength（遗忘曲线给的强度）低于 impressionMinStrength，或超过 impressionMaxAgeDays
//   · 想说未说：超过 pendingMaxAgeDays 还没说出去 —— 那多半已经不想说了
// 搬走 = 写进记忆空间 + 从 social-v2 状态里删掉（**先写后删**，写失败就保留）。
//
// 用法：
//   node scripts/vault-longtail.mjs            # 预演，只报告会搬什么
//   node scripts/vault-longtail.mjs --apply    # 真的搬
//   node scripts/vault-longtail.mjs --stats    # 只看记忆空间现状
//
// ⚠️ 桥接运行时不要直接跑 --apply：social-v2 状态在桥接内存里，它下次落盘会把删除动作覆盖回来。
//    正确顺序是「先停桥接 → 搬 → 起桥接」，或者等桥接空闲时跑（脚本会检测并提示）。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state', 'social-v2.json');

// 她的会话都跑在 /srv/qq-bridge\state\agents，mnemon 按 storageScope=workspaces 分片，
// 所以记忆空间的存储根就是这个 cwd 的 sha256。
const AGENT_CWD = path.join(ROOT, 'state', 'agents');
const MNEMON_ROOT = path.join(
  os.homedir(),
  '.mnemon',
  'workspaces',
  crypto.createHash('sha256').update(AGENT_CWD).digest('hex'),
);
const SPACE = 'longtail'; // 记忆空间 id（见 data/.dsh-memory-bodies.json）

const OPT = {
  topicMaxAgeDays: 14,
  impressionMaxAgeDays: 45,
  impressionMinStrength: 0.35,
  pendingMaxAgeDays: 7,
};

const args = new Set(process.argv.slice(2));
const apply = args.has('--apply');
const statsOnly = args.has('--stats');

// Windows 上 `mnemon` 只是 npm 的 .cmd/.sh 包装器，execFileSync 直接喊名字会 ENOENT。
// 这里解析到真正的入口 JS，用当前 node 跑，避免依赖 PATH 与 shell 类型。
const NPM_DIR = path.join(os.homedir(), 'AppData', 'Roaming', 'npm');
const MNEMON_JS = path.join(NPM_DIR, 'node_modules', '@mnemon-dev', 'mnemon', 'bin', 'mnemon.js');

function mnemon(argv, input) {
  if (!fs.existsSync(MNEMON_JS)) {
    throw new Error(`找不到 mnemon CLI：${MNEMON_JS}（先 npm i -g @mnemon-dev/mnemon）`);
  }
  return execFileSync(process.execPath, [MNEMON_JS, ...argv, '--data-dir', MNEMON_ROOT, '--store', SPACE], {
    encoding: 'utf8',
    input,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

if (statsOnly) {
  console.log(mnemon(['status']));
  process.exit(0);
}

const raw = JSON.parse(fs.readFileSync(STATE, 'utf8'));
const conv = raw.conversations || {};
const now = Date.now();
const day = 86400e3;

const picks = [];
for (const [key, st] of Object.entries(conv)) {
  if (!st || typeof st !== 'object') continue;
  for (const t of Array.isArray(st.activeTopics) ? st.activeTopics : []) {
    const at = Number(t?.at) || 0;
    if (t?.text && at > 0 && now - at > OPT.topicMaxAgeDays * day) {
      picks.push({ key, kind: 'topic', text: t.text, at, cat: 'context' });
    }
  }
  for (const [who, im] of Object.entries(st.memberImpressions || {})) {
    const at = Number(im?.at) || 0;
    const strength = Number(im?.strength ?? 1);
    const stale = (at > 0 && now - at > OPT.impressionMaxAgeDays * day) || strength < OPT.impressionMinStrength;
    if (im?.text && stale) {
      picks.push({ key, kind: 'impression', who, text: `${who}：${im.text}`, at, cat: 'insight' });
    }
  }
  for (const p of Array.isArray(st.pendingThoughts) ? st.pendingThoughts : []) {
    const at = Number(p?.at) || 0;
    if (p?.text && at > 0 && now - at > OPT.pendingMaxAgeDays * day) {
      picks.push({ key, kind: 'pending', text: p.text, at, cat: 'general' });
    }
  }
}

const fmt = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : '?');
if (picks.length === 0) {
  console.log('没有够格搬家的长尾记忆（判据：话题>14天 / 印象>45天或强度<0.35 / 想说未说>7天）。');
  console.log(`记忆空间存储根：${MNEMON_ROOT}`);
  process.exit(0);
}

console.log(`候选 ${picks.length} 条：`);
for (const p of picks) console.log(`  [${p.kind}] ${p.key}  ${fmt(p.at)}  ${String(p.text).slice(0, 60)}`);

if (!apply) {
  console.log('\n（预演。加 --apply 才会真的写进记忆空间并从注入区删除）');
  process.exit(0);
}

// 先确认桥接没在跑 —— 否则删除会被内存态写回，等于白搬。
const pidFile = path.join(ROOT, 'state', 'bridge.pid');
if (fs.existsSync(pidFile)) {
  const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
  let alive = false;
  try { process.kill(pid, 0); alive = true; } catch {}
  if (alive) {
    console.error(`桥接还在跑（pid ${pid}），先停桥接再搬，否则删除会被内存态覆盖。`);
    process.exit(2);
  }
}

let moved = 0;
for (const p of picks) {
  const text = `[${p.key}] ${p.text}`;
  try {
    mnemon(['remember', text, '--cat', p.cat, '--imp', '2', '--tags', `longtail,${p.kind}`, '--source', 'agent']);
    moved += 1;
  } catch (error) {
    console.error(`写入失败，保留原条目：${text.slice(0, 50)} — ${String(error?.stderr || error?.message || error).slice(0, 120)}`);
  }
}

// 只删「确实写进去了」的那些（按文本前缀匹配回原对象）
const movedSet = new Set();
for (const p of picks.slice(0, moved)) movedSet.add(`${p.key}|${p.kind}|${p.text}`);

for (const [key, st] of Object.entries(conv)) {
  if (!st || typeof st !== 'object') continue;
  if (Array.isArray(st.activeTopics)) {
    st.activeTopics = st.activeTopics.filter((t) => !movedSet.has(`${key}|topic|${t?.text}`));
  }
  if (Array.isArray(st.pendingThoughts)) {
    st.pendingThoughts = st.pendingThoughts.filter((t) => !movedSet.has(`${key}|pending|${t?.text}`));
  }
  for (const [who, im] of Object.entries(st.memberImpressions || {})) {
    if (movedSet.has(`${key}|impression|${who}：${im?.text}`)) delete st.memberImpressions[who];
  }
}

fs.writeFileSync(STATE, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
console.log(`\n已搬 ${moved}/${picks.length} 条进记忆空间「${SPACE}」，并从注入区删除。`);
console.log(`她下次想找：mnemon_recall(query="关键词")`);
