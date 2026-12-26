// 一张嘴（2026-12-19）—— 同一时刻只能在一个地方说话。
//
// 为什么要有它：
//   18:18 那次，群里那个她在回谜语，家里那个她也在解同一道题、还想发过去。两个窗口各跑一份她，
//   各自都觉得自己是本人 —— 这就是"三个人"的物理来源。身份文本四个窗口已经逐字一致（实测
//   self/role 四个 hash 全同），所以问题不在"她是谁写得不一样"，而在**能同时有两张嘴**。
//
// 规则只有一条：刚在 A 处说完，X 秒内不许在 B 处开口。同处连发不受影响（人也会连说两句）。
//
// 为什么是"冷却"而不是"锁"：
//   锁要申请/释放，进程一崩就卡住，还得处理超时和抢占；冷却只记一个时间戳，没有卡死态，
//   代价只是偶尔多等十几秒 —— 比"她卡死说不出话"划算得多。
import fs from 'node:fs';
import path from 'node:path';

export const SELF_SPEECH_FILE = 'self-speech.json';
export const SPEECH_WINDOW_MS = 12000;

export function selfSpeechPath(stateDir) {
  return path.join(stateDir, SELF_SPEECH_FILE);
}

export function readSpeech(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const key = String(j?.key ?? '');
    const at = Number(j?.at) || 0;
    return key && at > 0 ? { key, at } : null;
  } catch {
    return null;
  }
}

/** 记一笔"她刚在这里说过话"。写失败不抛：宁可漏拦一次，也不能因此让她说不出话。 */
export function noteSpeech(file, key, now = Date.now()) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify({ key: String(key), at: now })}\n`, 'utf8');
    fs.renameSync(tmp, file);
  } catch { /* 见上 */ }
}

/** 别处刚说过吗？返回 { key, agoSec, waitSec } 或 null。同一个 key 永远放行。 */
export function speechElsewhere(file, key, now = Date.now(), windowMs = SPEECH_WINDOW_MS) {
  const last = readSpeech(file);
  if (!last || last.key === String(key)) return null;
  const age = now - last.at;
  if (!(age >= 0 && age < windowMs)) return null;
  return { key: last.key, agoSec: Math.max(1, Math.round(age / 1000)), waitSec: Math.max(1, Math.ceil((windowMs - age) / 1000)) };
}

/** 给模型看的一句话。要说清"在哪儿说过、等多久、别重试"。 */
export function describeSpeechElsewhere(info) {
  const place = /^group:/.test(info.key) ? '群里' : '私聊里';
  return `你 ${info.agoSec} 秒前刚在${place}说完话。一个人不能同时站在两处开口——这句先等 ${info.waitSec} 秒，或者先回那边收个尾。别重试，重试还是会被挡。`;
}
