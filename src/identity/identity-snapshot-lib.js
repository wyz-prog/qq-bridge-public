// 身份快照（2026-11-27）：回答"她还是不是她"。
//
// 为什么需要（社区依据）：
//   · ANCHOR / Best Friends, Not Forever（arXiv 2607.28818）：长程陪伴 agent 有两种失败——
//     persona collapse（丢掉角色、边界、价值观）和 behavioral drift（被日常一点点磨偏）。
//     两者在控制台的数值曲线上看不出来，必须拿"原始身份"跟"现在"比。
//   · MicroVerse（arXiv 2608.15844）：不可变 soul file + 可变当前身份，离线比较两者的边界变化。
//     这里对应：宪法 / 角色卡做一次性快照（之后不覆盖），每次读到当前值再比对。
//
// 边界：
//   · 零模型调用，只算 hash 与字数差；快照只建一次，已存在就永不覆盖（防止"越比越像"）。
//   · 只做观测，不改任何身份文件；漂移是否要处理，由管理员决定。
//   · 快照文件损坏 → 返回 null，接口那侧降级成"未建立基准"，不崩。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex').slice(0, 16);
}

export function identitySnapshotPath(stateDir) {
  return path.join(stateDir, 'identity-snapshot.json');
}

/** 生成一份快照（纯函数，不写盘）。 */
export function buildIdentitySnapshot({ constitution = '', roleName = '', roleText = '', at = Date.now() } = {}) {
  return {
    version: 1,
    at: Number(at) || Date.now(),
    constitution: { chars: String(constitution).length, sha256: sha256Text(constitution) },
    role: { name: String(roleName || ''), chars: String(roleText).length, sha256: sha256Text(roleText) },
    // 性情基线是固定 0.5（见 disposition-lib）：这里只留一份"出生时的样子"，方便对照
    dispositionSeed: { tenderness: 0.5, guard: 0.5, trust: 0.5, playfulness: 0.5 }
  };
}

export function loadIdentitySnapshot(stateDir) {
  try {
    const j = JSON.parse(fs.readFileSync(identitySnapshotPath(stateDir), 'utf8'));
    if (!j || !j.constitution || !j.role) return null;
    return j;
  } catch {
    return null;
  }
}

/**
 * 没有就建，有就原样返回（一次性基准，永不覆盖）。
 * @returns {{ created: boolean, snapshot: object }}
 */
export function ensureIdentitySnapshot(stateDir, input = {}) {
  const existing = loadIdentitySnapshot(stateDir);
  if (existing) return { created: false, snapshot: existing };
  const snapshot = buildIdentitySnapshot(input);
  try {
    fs.mkdirSync(path.dirname(identitySnapshotPath(stateDir)), { recursive: true });
    const file = identitySnapshotPath(stateDir);
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    /* 写不进去也不影响比对：本次直接用内存里的快照 */
  }
  return { created: true, snapshot };
}

/**
 * 原始 vs 现在。
 * @returns {null | { snapshotAt, constitution:{changed,chars,charsAtSnapshot},
 *   role:{name,changed,renamed,chars,charsAtSnapshot}, disposition:{axes,maxDeviation}, ok }}
 */
export function compareIdentity(snapshot, { constitution = '', roleName = '', roleText = '', dispositionAxes = {} } = {}) {
  if (!snapshot) return null;
  const consNow = sha256Text(constitution);
  const roleNow = sha256Text(roleText);
  const axes = Object.entries(dispositionAxes || {}).map(([k, a]) => ({
    axis: k,
    value: Number(a?.value) || 0.5,
    deviation: Number(((Number(a?.value) || 0.5) - 0.5).toFixed(3))
  }));
  const maxDeviation = axes.slice().sort((a, b) => Math.abs(b.deviation) - Math.abs(a.deviation))[0] || null;
  return {
    snapshotAt: Number(snapshot.at) || 0,
    constitution: {
      changed: consNow !== snapshot.constitution?.sha256,
      chars: String(constitution).length,
      charsAtSnapshot: Number(snapshot.constitution?.chars) || 0
    },
    role: {
      name: String(roleName || ''),
      renamed: String(roleName || '') !== String(snapshot.role?.name || ''),
      changed: roleNow !== snapshot.role?.sha256,
      chars: String(roleText).length,
      charsAtSnapshot: Number(snapshot.role?.chars) || 0
    },
    disposition: { axes, maxDeviation },
    ok: consNow === snapshot.constitution?.sha256 && roleNow === snapshot.role?.sha256
  };
}
