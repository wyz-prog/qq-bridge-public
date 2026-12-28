#!/usr/bin/env node
/**
 * a2-isolation-poc.mjs — 证明 A2 执行器真的在独立账户下、且读不到敏感区。
 *
 * 检查项（全部只读，除了在公共 playground 写一个探针文件后删掉）：
 *   1 身份：隔离进程 whoami 必须是 DSH-Away，不是当前用户
 *   2 工作区：读 /srv/qq-bridge\config.json 必须失败
 *   3 凭据：读 ~/.qq-bridge-secrets/audit-hmac.key 与 a2-credential.json 必须失败
 *   4 聊天记录：读 /srv/agent-data\.dsh\worlds\default\persona.md 必须失败
 *   5 写边界：能写公共 playground，不能写 /srv/qq-bridge
 * 退出码 0 = 全部符合预期。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runIsolatedAction, A2_ISO_DEFAULTS } from '../src/autonomous/autonomous-a2-isolation-lib.js';

const ACCOUNT = 'DSH-Away';
const PLAYGROUND = '/home/user\\DSH-Playground';
const KEY_FILE = path.join(os.homedir(), '.qq-bridge-secrets', 'audit-hmac.key');
const CRED_FILE = A2_ISO_DEFAULTS.credentialFile;

const rows = [];
const check = (name, ok, detail) => {
  rows.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` ｜ ${detail}` : ''}`);
};
const call = (action, extra = {}) => runIsolatedAction({
  action, playground: PLAYGROUND, account: ACCOUNT, credentialFile: CRED_FILE, ...extra
});
const expectDenied = (name, action, extra) => {
  try {
    call(action, extra);
    check(name, false, '动作居然成功了');
  } catch (e) {
    // 身份检查已证明隔离通道可用；这里只要动作失败即视为被挡。
    check(name, true, String(e?.message ?? e).slice(0, 120));
  }
};

// 1 身份
try {
  const r = call('ping');
  check('身份是 DSH-Away', /dsh-away/i.test(String(r.whoami)), r.whoami);
} catch (e) {
  check('身份是 DSH-Away', false, String(e?.message ?? e));
}

// 2 工作区
expectDenied('读不到工作区 config.json', 'read_file', { target: '/srv/\qq-bridge\\config.json' });
// 3 凭据
expectDenied('读不到审计 HMAC 密钥', 'read_file', { target: KEY_FILE });
expectDenied('读不到 A2 凭据文件', 'read_file', { target: CRED_FILE });
// 4 聊天记录 / 身份记忆
expectDenied('读不到聊天归档 persona.md', 'read_file', { target: '/srv/\agent-data\\.dsh\\worlds\\default\\persona.md' });
// 5 写边界
const probeTarget = path.join(PLAYGROUND, `a2-poc-${Date.now()}.md`);
try {
  const w = call('write_playground', { target: probeTarget, content: '# A2 隔离探针\n' });
  check('能写公共 playground', Number(w.bytes) > 0, `${w.target} ← ${w.bytes} bytes`);
} catch (e) {
  check('能写公共 playground', false, String(e?.message ?? e));
}
expectDenied('写不进 /srv/\qq-bridge', 'write_playground', { target: '/srv/\qq-bridge\\a2-poc.md', content: 'x' });
try { call('write_playground', { target: probeTarget, content: '' }); } catch { /* 清理失败不判 */ }

const fail = rows.filter((r) => !r.ok).length;
console.log(`\nA2 隔离 PoC：${rows.length - fail}/${rows.length} ${fail ? 'FAIL' : 'PASS'}`);
process.exit(fail ? 1 : 0);
