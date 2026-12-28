#!/usr/bin/env node
/**
 * 旁路采集器（inverted ingestion）：不碰任何业务代码，只盯着 social-v2.json，
 * 把新出现的消息搬进她的账本 activity.jsonl。
 *
 * 为什么不直接在收发函数里埋点：
 *   1) 那几个文件是「逐字节搬出」的生成物，有保真审计盯着，手改会挂审计；
 *   2) 本文件的读法是 ESAA-Conversational 的原样做法——native log → 确定性适配器 → 事件，
 *      适配器坏了只是账本停更，收发消息一点不受影响。
 *
 * 幂等：事件 id 由 (地方|seq|时间|正文) 算哈希，重复扫到不会重复记。
 * 跑法：node scripts/self-log-tap.mjs            （前台，Ctrl+C 停）
 *      node scripts/self-log-tap.mjs --interval 15
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { appendSelfEvent, readSelfEvents } from '../src/self/self-log.js';
import { projectSelf } from '../src/self/self-project.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const STATE_DIR = path.join(ROOT, 'state');
const SOCIAL = path.join(STATE_DIR, 'social-v2.json');
const PID_FILE = path.join(STATE_DIR, 'self', 'tap.pid');

const argInt = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) || def : def;
};
const INTERVAL_MS = Math.max(5, argInt('interval', 15)) * 1000;
const once = process.argv.includes('--once');

function readSocial() {
  try {
    return JSON.parse(fs.readFileSync(SOCIAL, 'utf8'));
  } catch {
    return null;
  }
}

// 已登记过的 id 先装进内存，之后靠它去重（进程重启也能接上）
const seen = new Set();
for (const e of readSelfEvents(STATE_DIR, { limit: 0 })) seen.add(e.id);

// 重要度 1~5：本地启发式顶替 LLM 打分——点对点私聊、叫到她名字、带托付/约定的句子权重大一点，
// 让她翻账时先翻到"跟她有关、有人托付过"的，而不是满屏群聊水话。
function weightOf(key, text, isSelf) {
  const s = String(text || '');
  let w = 1;
  if (String(key).startsWith('private:')) w = 3;
  if (/小吉|小鲸鱼|吉吉/.test(s)) w = Math.max(w, 3);
  if (/答应|记得|提醒|帮我|帮个忙|明天|回头|别忘了|欠你/.test(s)) w = Math.max(w, 2);
  if (isSelf && /答应|保证|我记着|回头我|明天我/.test(s)) w = 5;
  return w;
}

function tapOnce() {
  const st = readSocial();
  const convs = st?.conversations && typeof st.conversations === 'object' ? st.conversations : {};
  let added = 0;
  for (const [key, conv] of Object.entries(convs)) {
    const msgs = Array.isArray(conv?.recentMessages) ? conv.recentMessages.slice(-100) : [];
    for (const m of msgs) {
      const text = String(m?.plain ?? m?.text ?? '').trim();
      if (!text) continue;
      if (m?.systemNotice === true) continue; // 系统提醒不是她说的话
      const at = Number(m?.time) || 0;
      if (!at) continue;
      const id = `tap-${crypto.createHash('sha1').update(`${key}|${m?.seq ?? ''}|${at}|${m?.isSelf ? 1 : 0}|${text}`).digest('hex').slice(0, 16)}`;
      if (seen.has(id)) continue;
      const r = appendSelfEvent(STATE_DIR, {
        id,
        at,
        event: m?.isSelf ? 'turn.out' : 'turn.in',
        place: key,
        actor: m?.isSelf ? 'self' : 'human',
        who: m?.isSelf ? '' : String(m?.sender ?? ''),
        text,
        w: weightOf(key, text, Boolean(m?.isSelf)),
        src: 'tap'
      });
      if (r.ok) {
        seen.add(id);
        added += 1;
      }
    }
  }
  if (added > 0) {
    const pr = projectSelf(STATE_DIR);
    console.log(`[tap] ${new Date().toLocaleTimeString('zh-CN')} 记了 ${added} 条；投影${pr.ok ? '已更新' : `没更新（${pr.reason}）`}`);
  }
  return added;
}

// 单实例：pid 文件里那个进程还活着，就不许再起第二个
try {
  const old = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
  if (old && old !== process.pid) {
    try {
      process.kill(old, 0);
      console.error(`已经有一个采集器在跑（pid ${old}），这个退出。`);
      process.exit(0);
    } catch { /* 旧进程没了，接管 */ }
  }
} catch { /* 没有 pid 文件，正常 */ }
fs.mkdirSync(path.dirname(PID_FILE), { recursive: true });
fs.writeFileSync(PID_FILE, String(process.pid));

function cleanup() {
  try {
    if (Number(fs.readFileSync(PID_FILE, 'utf8').trim()) === process.pid) fs.unlinkSync(PID_FILE);
  } catch { /* ignore */ }
}
process.on('SIGINT', () => { cleanup(); process.exit(0); });
process.on('SIGTERM', () => { cleanup(); process.exit(0); });

const first = tapOnce();
console.log(`[tap] 起来了（pid ${process.pid}）；首轮 ${first} 条，之后每 ${INTERVAL_MS / 1000}s 扫一次`);
if (once) {
  cleanup();
  process.exit(0);
}
setInterval(() => {
  try { tapOnce(); } catch (e) { console.error(`[tap] 这一轮失败（不影响消息）：${e?.message ?? e}`); }
}, INTERVAL_MS);
