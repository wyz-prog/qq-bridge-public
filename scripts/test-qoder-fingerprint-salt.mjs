#!/usr/bin/env node
// test-qoder-fingerprint-salt.mjs — 红判据：两个 Qoder 账号必须各自的 installSalt 生效，
// 设备指纹（machineId/Type/Token）按「凭证 + 该号 salt」派生，两号彻底隔离。
//
// 判据对象：scripts/lib/qoder-salt.mjs 的纯函数 + 插件接线检查。
// 首次运行应 FAIL（模块不存在），落地后应全绿，反向摘掉 salt 逻辑应再 FAIL。

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = 'D:/qq-bridge';
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log('  PASS', name); }
  else { fail++; console.log('  FAIL', name, detail ? '→ ' + detail : ''); }
};

// 账号配置（脱敏：只取 id，不打印 pat）
const ACC = '/home/user/.dsh/.qoder-accounts.cn.json';
const accts = JSON.parse(fs.readFileSync(ACC, 'utf8')).accounts;
const idA = accts[0].id, idB = accts[1].id;

// 被测模块
const modPath = path.join(ROOT, 'scripts/lib/qoder-salt.mjs');
let M = null;
if (fs.existsSync(modPath)) M = await import(pathToFileURL(modPath).href);

console.log('=== 1. 纯函数：按凭证读 salt ===');
ok('模块存在', !!M);
if (M) {
  // 造一份带 salt 的配置（不写真实文件）
  const cfg = { accounts: [
    { id: idA, installSalt: 'salt-A-7f3c' },
    { id: idB, installSalt: 'salt-B-91d2' },
  ] };
  const saltA = M.installSaltForCredential(idA, cfg);
  const saltB = M.installSaltForCredential(idB, cfg);
  ok('A 号 salt 正确读出', saltA === 'salt-A-7f3c', String(saltA));
  ok('B 号 salt 正确读出', saltB === 'salt-B-91d2', String(saltB));
  ok('两号 salt 不同', saltA !== saltB);
  ok('无 salt 字段时返回空串（向后兼容）', M.installSaltForCredential('pat-unknown', cfg) === '');
  ok('无配置对象时返回空串', M.installSaltForCredential(idA, null) === '');
}

console.log('=== 2. 指纹派生：不同 salt 产出不同 machineId ===');
if (M && M.deriveFingerprint) {
  const fA = M.deriveFingerprint(idA, 'salt-A-7f3c');
  const fB = M.deriveFingerprint(idB, 'salt-B-91d2');
  ok('machineId 不同', fA.machineId !== fB.machineId, `${fA.machineId} vs ${fB.machineId}`);
  ok('machineType 不同', fA.machineType !== fB.machineType);
  ok('machineToken 不同', fA.machineToken !== fB.machineToken);
  // 同一凭证同一 salt 必须稳定（幂等）
  const fA2 = M.deriveFingerprint(idA, 'salt-A-7f3c');
  ok('同凭证同 salt 指纹稳定', JSON.stringify(fA) === JSON.stringify(fA2));
  // 关键反向：同凭证换 salt 指纹必须变
  const fA3 = M.deriveFingerprint(idA, 'salt-CHANGED');
  ok('同凭证换 salt 指纹改变（反向判据）', fA3.machineId !== fA.machineId);
  // 三件套字段齐全
  ok('machineId 是 32 位 hex', /^[0-9a-f]{32}$/.test(fA.machineId), fA.machineId);
  ok('machineType 18 位', fA.machineType.length === 18, fA.machineType);
  ok('machineToken 43 位', fA.machineToken.length === 43, String(fA.machineToken.length));
} else {
  ok('deriveFingerprint 可用', false, '模块或函数不存在');
}

console.log('=== 3. 真实账号配置已写入 salt ===');
const acctWithSalt = accts.filter(a => typeof a.installSalt === 'string' && a.installSalt.length > 0);
ok('两个账号都写了 installSalt', acctWithSalt.length === accts.length, `${acctWithSalt.length}/${accts.length}`);
ok('真实两号 salt 值不同', new Set(acctWithSalt.map(a => a.installSalt)).size === acctWithSalt.length);

console.log('=== 4. 插件接线：exchangeJobToken 按凭证查 salt ===');
const PLUG = '/home/user/.dsh/profiles/desktop/node_modules/@dmh2002/dsh-connect-qoder/lib';
const hostFile = fs.readdirSync(PLUG).find(f => /^host-heartbeat-.*\.js$/.test(f));
ok('找到插件宿主文件', !!hostFile, String(hostFile));
if (hostFile) {
  const src = fs.readFileSync(path.join(PLUG, hostFile), 'utf8');
  ok('exchangeJobToken 调用带凭证级 salt', /credentialSalt|installSaltForCredential|saltForCredential/.test(src));
  ok('三件套头仍在（cosy-machinetoken/type）', /cosy-machinetoken/.test(src) && /cosy-machinetype/.test(src));
  ok('读账号配置 .qoder-accounts.cn.json', /\.qoder-accounts\.cn\.json/.test(src));
}

console.log(`\n结果：${pass} PASS / ${fail} FAIL`);
process.exit(fail > 0 ? 1 : 0);
