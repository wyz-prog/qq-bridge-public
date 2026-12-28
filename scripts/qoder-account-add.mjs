#!/usr/bin/env node
// qoder-account-add.mjs — 把一个新 Qoder CN PAT 安全加入账号池。
//
// 用法: node scripts/qoder-account-add.mjs <pt-...> [显示名]
// 作用: 校验格式 → 备份账号池 → 去重 → 追加 → 只打印指纹，不回显 token 明文。
// 数据源: ~/.dsh/.qoder-accounts.cn.json（与 qoder-campaign-probe.mjs 同一份）

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const ACC = path.join(os.homedir(), '.dsh', '.qoder-accounts.cn.json');
let pat = (process.argv[2] || '').trim();
if (!pat) {
  // 无参时从 stdin 读，避免 PAT 进命令行参数/进程列表
  pat = fs.readFileSync(0, 'utf8').trim();
}
const name = (process.argv[3] || '').trim();

if (!/^pt-[A-Za-z0-9_-]{20,}$/.test(pat)) {
  console.error('PAT 格式不对: 应为 pt- 开头 + 至少 20 位字母数字/-/_');
  process.exit(1);
}

// id 派生规则与现有池一致: pat- + sha256(pat) 前16位
const id = 'pat-' + crypto.createHash('sha256').update(pat).digest('hex').slice(0, 16);
const pool = JSON.parse(fs.readFileSync(ACC, 'utf8'));
if (!Array.isArray(pool.accounts)) pool.accounts = [];

if (pool.accounts.some((a) => a.id === id || a.pat === pat)) {
  console.log('已存在, 未重复添加: ' + id);
  process.exit(0);
}

const ts = Date.now();
const backup = ACC + '.bak-add-' + new Date(ts).toISOString().replace(/[:.]/g, '-');
fs.copyFileSync(ACC, backup);

const label = name || id.slice(-8);
pool.accounts.push({ id, accountName: label, pat, addedAtMs: ts });
fs.writeFileSync(ACC, JSON.stringify(pool, null, 2) + '\n');

console.log('已加入: ' + id + '  显示名=' + label);
console.log('备份: ' + path.basename(backup));
console.log('账号总数: ' + pool.accounts.length);
console.log('token 未回显 (len=' + pat.length + ')');
