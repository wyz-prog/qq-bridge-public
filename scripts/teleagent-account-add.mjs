#!/usr/bin/env node
/**
 * teleagent-account-add.mjs — 天翼 TeleAgent 账号一键入池（带独立设备指纹防封）
 *
 * 用法（token 从标准输入读，绝不进命令行参数/不回显）：
 *   Get-Clipboard -Raw | node scripts/teleagent-account-add.mjs
 *   # 或：node scripts/teleagent-account-add.mjs < token.txt
 *
 * 输入形态（二选一）：
 *   1. token 本体：tenant:JWT（凭据库同款，如 Em9xR4:eyJ...）
 *   2. deeplink 整条：teleai-cowork://auth?token=...（自动解出 token）
 *
 * 做的三件防封大事：
 *   1. 从 token 解 accountId → 写独立 ref TELEAGENT_ACCOUNT_<id>（不碰现有号）
 *   2. 每号配独立 install_id(UUID) + device_id(12位hex)，与现有号隔离
 *   3. 写前整库备份、按 accountId 去重、token 全程不回显
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, randomBytes, createHash } from 'node:crypto';

const CRED = path.join(os.homedir(), '.dsh', '.credentials.yaml');

// ── 读 stdin（token 不进 argv） ────────────────────────────────────────────
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (raw += d));
process.stdin.on('end', () => main(raw.trim()));

function extractToken(input) {
  if (!input) return null;
  // 形态2：deeplink
  if (input.startsWith('teleai-cowork://')) {
    try {
      const u = new URL(input);
      return u.searchParams.get('token') || null;
    } catch {
      const m = input.match(/[?&]token=([^&]+)/);
      return m ? decodeURIComponent(m[1]) : null;
    }
  }
  // 形态1：tenant:JWT 或裸 JWT
  if (/^[A-Za-z0-9_-]+:eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(input)) return input;
  if (/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(input)) return input;
  return null;
}

function decodeJwt(token) {
  // token 可能是 tenant:JWT，取 JWT 部分
  const jwt = token.includes(':') ? token.slice(token.indexOf(':') + 1) : token;
  const seg = jwt.split('.')[1];
  if (!seg) throw new Error('token 不是合法 JWT');
  return JSON.parse(Buffer.from(seg, 'base64url').toString('utf8'));
}

async function main(input) {
  const token = extractToken(input);
  if (!token) {
    // 只报形态，不回显内容
    console.error('输入不是可识别的天翼 token（tenant:JWT / deeplink / 裸 JWT 均不匹配）');
    console.error('len=' + input.length + ' prefix=' + input.slice(0, 6));
    process.exit(1);
  }

  let payload;
  try { payload = decodeJwt(token); }
  catch (e) { console.error('JWT 解析失败: ' + e.message); process.exit(1); }

  const accountId = payload.accountId ?? payload.userId ?? payload.sub;
  if (!accountId || !/^\d+$/.test(String(accountId))) {
    console.error('token 解不出数字 accountId（fields=' + Object.keys(payload).join(',') + '）');
    process.exit(1);
  }

  const acctRef = 'TELEAGENT_ACCOUNT_' + accountId;
  const instRef = 'TELEAGENT_ROT_INSTALL_' + accountId;
  const devRef = 'TELEAGENT_ROT_DEVICE_' + accountId;

  let text = fs.readFileSync(CRED, 'utf8');

  // 去重：已存在则不重复写
  if (new RegExp('^\\s*' + acctRef + '\\s*:', 'm').test(text)) {
    console.log('ALREADY_IN_POOL ' + acctRef + ' — 未改动');
    process.exit(0);
  }

  // 备份（整库）
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const bak = CRED + '.bak-teleagent-add-' + ts;
  fs.copyFileSync(CRED, bak);
  console.log('BACKUP ' + path.basename(bak));

  // 独立指纹：install(UUID) + device(12hex)，与现有号隔离
  const installId = randomUUID();
  const deviceId = randomBytes(6).toString('hex');

  // 定位 refs 段（凭据库写在这段下，缩进 2 空格）
  const refBlock = text.match(/^refs:\s*$/m)
    ? text.indexOf('\n', text.search(/^refs:\s*$/m)) + 1
    : -1;
  if (refBlock < 0) { console.error('找不到 refs 段，未写入'); process.exit(1); }

  // 在 refs 段末尾追加三条：账号 token + 独立 install + 独立 device
  // YAML 单引号字符串，值内无单引号（JWT 不含单引号）
  const lines = text.split(/\r?\n/);
  let insertAt = lines.length;
  // 找 refs 段内最后一个 TELEAGENT_ 行之后插入
  for (let i = refBlock > 0 ? text.slice(0, refBlock).split(/\r?\n/).length : 0; i < lines.length; i++) {
    if (/^\s{2}TELEAGENT_/.test(lines[i])) insertAt = i + 1;
  }
  const block = [
    '  ' + acctRef + ": '" + token + "'",
    '  ' + instRef + ': ' + installId,
    '  ' + devRef + ': ' + deviceId,
  ];
  lines.splice(insertAt, 0, ...block);
  fs.writeFileSync(CRED, lines.join('\n'));

  // 校验：三条都写进去了
  const check = fs.readFileSync(CRED, 'utf8');
  const ok = [acctRef, instRef, devRef].every((r) => new RegExp('^\\s*' + r + '\\s*:', 'm').test(check));
  const fpOk = new RegExp('^\\s*' + devRef + ': ' + deviceId + '\\s*$', 'm').test(check);

  console.log('ACCOUNT_REF ' + acctRef);
  console.log('FINGERPRINT install=' + installId.slice(0, 8) + '… device=' + deviceId + ' (12hex, 独立)');
  console.log('WRITE_OK ' + ok + ' FINGERPRINT_PERSISTED ' + fpOk);
  console.log('DONE — token 未回显。重启 DSH 后轮换自动纳入新号。');
}
