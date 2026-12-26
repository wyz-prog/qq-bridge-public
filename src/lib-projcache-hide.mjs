/**
 * lib-projcache-hide.mjs —— 归档后把 DSH 会话投影移入隔离区的纯逻辑 + 执行器
 *
 * 真根（2026-12-08 实测）：DSH 的 archiveSession 是空操作——内存态 session/list 不减、
 * workspace.json 不回写、asar 无实现、无删除端点。界面按 session_projcache 投影全量渲染，
 * 所以归档后会话仍挂在列表。唯一可行的「隐藏」= 把该会话的 projcache 投影文件移入隔离区
 * （实测删除后 25s 未重建；移入隔离区保留源文件，可原样移回恢复）。
 *
 * 安全：家会话/活跃映射/非法 id 一律不隐藏；只隐藏「已归档退役」的机器/历史会话；
 *       移动而非删除，隔离区集中存放，可恢复。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/** 小吉的家 —— DSH home session，永不隐藏 */
export const HOME_SESSION_ID = 'session-0bec137e-7525-47a1-8e67-97bc8f6ea2a1';

/** 默认 projcache 目录 */
export function defaultProjcacheDir() {
  return path.join(os.homedir(), '.dsh', 'storages', 'session_projcache', 'sessions');
}

/** 默认隔离区目录（带时间戳，集中存放，可恢复） */
export function defaultQuarantineDir(base = path.join(process.cwd(), 'state')) {
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return path.join(base, 'projcache-hidden-' + ts);
}

/**
 * 纯函数：判断一个 sessionId 归档后是否应隐藏其投影。
 * @param {object} p
 * @param {string} p.sessionId       要判的会话 id
 * @param {Set} p.protectedIds       保护集（家会话 + 当前活跃映射）
 * @param {Set} [p.registeredIds]    可选：登记在册的会话 id；给了则只隐藏在册的（更保守）
 * @returns {boolean}
 */
export function shouldHideProjection({ sessionId, protectedIds, registeredIds }) {
  if (typeof sessionId !== 'string' || !sessionId.startsWith('session-')) return false;
  // 硬编码永久保护：家会话永不隐藏，不依赖调用方是否传对它（defense in depth）
  if (sessionId === HOME_SESSION_ID) return false;
  const prot = protectedIds instanceof Set ? protectedIds : new Set();
  if (prot.has(sessionId)) return false;
  if (registeredIds instanceof Set && registeredIds.size > 0 && !registeredIds.has(sessionId)) return false;
  return true;
}

/**
 * 执行器：把单个投影文件移入隔离区（移动而非删除，可恢复）。
 * @param {string} sessionId
 * @param {object} opts
 * @param {string} opts.projcacheDir  投影目录
 * @param {string} opts.quarantineDir 隔离区目录
 * @returns {{moved:boolean, sid:string, from?:string, to?:string, reason?:string}}
 */
export function hideProjection(sessionId, { projcacheDir, quarantineDir } = {}) {
  const pc = projcacheDir || defaultProjcacheDir();
  const q = quarantineDir || defaultQuarantineDir();
  const src = path.join(pc, sessionId + '.json');
  try {
    if (!fs.existsSync(src)) return { moved: false, sid: sessionId, reason: '投影文件不存在' };
    fs.mkdirSync(q, { recursive: true });
    const dst = path.join(q, sessionId + '.json');
    fs.renameSync(src, dst);
    return { moved: true, sid: sessionId, from: src, to: dst };
  } catch (e) {
    return { moved: false, sid: sessionId, reason: e?.message || String(e) };
  }
}

/**
 * 批量隐藏：从 proto 列表里挑出应隐藏的并移入隔离区，返回结果汇总。
 * 纯挑选 + 执行分离，便于测试与反向验证。
 */
export function hideBatch({ sessionIds, protectedIds, registeredIds, projcacheDir, quarantineDir }) {
  const picked = (sessionIds || []).filter((sid) => shouldHideProjection({ sessionId: sid, protectedIds, registeredIds }));
  const q = quarantineDir || defaultQuarantineDir();
  let moved = 0;
  const failures = [];
  for (const sid of picked) {
    const r = hideProjection(sid, { projcacheDir, quarantineDir: q });
    if (r.moved) moved++;
    else failures.push({ sid, reason: r.reason });
  }
  return { picked: picked.length, moved, failures, quarantineDir: q };
}
