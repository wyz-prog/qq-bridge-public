// 她在哪儿（2026-12-19）——"一个身体"的显式记录。
//
// 为什么不是"多个会话共享记忆"：那样等于几个身体用一份记忆，各自还是各的。
// 社区里做成的都是同一个形状（Cloudflare Durable Objects 的 getByName + keepAlive、
// Restate Durable Actors 的 per-key 独占执行、Akka 的 single-writer）：
//   **一个可寻址的身份 + 一份库 + 一个收件箱 + 同一时刻只有一个执行者。**
// 这个文件就是那个"执行者是谁、还活着吗"的记录，别的地方（唤醒、发消息、控制台）都读它。
//
// 只用时间戳，不用锁：锁会卡死，时间戳最多让下一个地方多等一会儿。
import fs from 'node:fs';
import path from 'node:path';

export const PRESENCE_FILE = 'presence.json';
export const PRESENCE_TTL_MS = 90000;

export function presencePath(stateDir) {
  return path.join(stateDir, 'self', PRESENCE_FILE);
}

export function readPresence(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const holder = String(j?.holder ?? '');
    const hb = Number(j?.hb) || 0;
    const ttlMs = Number(j?.ttlMs) || PRESENCE_TTL_MS;
    if (!holder || hb <= 0) return null;
    return { holder, hb, since: Number(j?.since) || hb, ttlMs };
  } catch {
    return null;
  }
}

function write(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(obj)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * 占住身体。给别人抢不走，除非对方的心跳过期。
 * 返回 { ok, took, holder }：ok=false 表示别人还活着，这次不该由你开口。
 */
export function claim(file, holder, now = Date.now(), ttlMs = PRESENCE_TTL_MS) {
  const cur = readPresence(file);
  const alive = cur && now - cur.hb < cur.ttlMs;
  if (alive && cur.holder !== String(holder)) {
    return { ok: false, took: false, holder: cur.holder, remainingSec: Math.ceil((cur.ttlMs - (now - cur.hb)) / 1000) };
  }
  const same = cur && cur.holder === String(holder) && now - cur.hb < cur.ttlMs;
  try {
    write(file, { holder: String(holder), since: same ? cur.since : now, hb: now, ttlMs });
  } catch {
    return { ok: true, took: true, holder: String(holder), writeFailed: true };
  }
  return { ok: true, took: !same, holder: String(holder) };
}

export function heartbeat(file, holder, now = Date.now()) {
  const cur = readPresence(file);
  if (!cur || cur.holder !== String(holder) || now - cur.hb >= cur.ttlMs) return false;
  try {
    write(file, { ...cur, hb: now });
    return true;
  } catch {
    return false;
  }
}

export function release(file, holder) {
  const cur = readPresence(file);
  if (!cur || cur.holder !== String(holder)) return false;
  try {
    fs.rmSync(file, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** 现在谁在？没人在跑就返回 null（不是错，是"她没醒着"）。 */
export function whoIsThere(file, now = Date.now()) {
  const cur = readPresence(file);
  if (!cur) return null;
  const age = now - cur.hb;
  if (age >= cur.ttlMs) return null;
  return { holder: cur.holder, since: cur.since, ageSec: Math.max(1, Math.round(age / 1000)), remainingSec: Math.ceil((cur.ttlMs - age) / 1000) };
}

/** 给模型/控制台看的一句人话。 */
export function describePresence(info) {
  if (!info) return '现在没人在跑她（身体空着，谁都能起来）';
  const place = /^group:/.test(info.holder) ? '群里' : '私聊里';
  return `她此刻在${place}（${info.holder}），已经醒了 ${info.ageSec} 秒，${info.remainingSec} 秒后没动静就算放下身体`;
}
