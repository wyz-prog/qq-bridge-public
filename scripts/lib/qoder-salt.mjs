// qoder-salt.mjs — Qoder 聊天通道「每账号独立 installSalt」的纯函数实现。
//
// 背景：dsh-connect-qoder 的设备指纹 deriveFingerprint(uid, credential, installSalt)
// 以 PAT 为种子派生三件套（machineId/Type/Token）。原实现 installSalt 是 client 实例级
// 参数，一个 client 服务多个账号 → 两号共用一个 salt，只靠 PAT 区分。
// 本模块把 salt 变成「按凭证查表」，让两个账号即使同一 client 实例也用完全不同的盐，
// 指纹三件套彻底隔离。算法逐字复刻插件 host-heartbeat-*.js，保证与服务端校验一致。

import crypto from 'node:crypto';

/** 与插件一致：saltedSeed(seed, installSalt) */
export function saltedSeed(seed, installSalt) {
  return installSalt ? `${seed}|salt:${installSalt}` : seed;
}

const md5Hex = (s) => crypto.createHash('md5').update(s).digest('hex');
const sha512Base64Url = (s) => crypto.createHash('sha512').update(s).digest('base64url');
const deriveId = (seed, salt, installSalt) => md5Hex(`${salt}:${saltedSeed(seed, installSalt)}`);

/**
 * 复刻插件 deriveFingerprint：以凭证为种子 + 该凭证的 installSalt 派生三件套。
 * @param {string} credential PAT 凭证（作为种子）
 * @param {string} installSalt 该账号独立盐
 * @returns {{machineId:string,machineType:string,machineToken:string}}
 */
export function deriveFingerprint(credential, installSalt) {
  const seed = `cred:${credential}`;
  return {
    machineId: deriveId(seed, 'machine', installSalt),
    machineType: deriveId(seed, 'machinetype', installSalt).slice(0, 18),
    machineToken: sha512Base64Url(`machinetoken:${saltedSeed(seed, installSalt)}`).slice(0, 43),
  };
}

/**
 * 从账号配置里按凭证 id 查该号的 installSalt。
 * @param {string} credential 凭证（PAT）或账号 id
 * @param {object|null} cfg 账号配置对象 { accounts: [...] }
 * @returns {string} 命中返回 salt 字符串，未命中返回空串（向后兼容原行为）
 */
export function installSaltForCredential(credential, cfg) {
  if (!cfg || !Array.isArray(cfg.accounts)) return '';
  const hit = cfg.accounts.find((a) => a.id === credential || a.pat === credential);
  return hit && typeof hit.installSalt === 'string' ? hit.installSalt : '';
}
