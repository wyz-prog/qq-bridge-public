// 签发/查看身份票（2026-12-19）。幂等：已有票就原样保留，不无谓轮换。
//
//   node scripts/issue-identity-token.mjs            # 有就显示掩码，没有就签发
//   node scripts/issue-identity-token.mjs --rotate   # 轮换（旧票备份成 .bak-时间戳）
//   node scripts/issue-identity-token.mjs --show     # 只报状态，不做任何写
//
// 票只在 state/identity-token.json，0600。终端只打印掩码；不要整串贴进对话/日志/回复。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureIdentityToken, identityTokenPath, readIdentityTokenFile } from '../src/identity/identity-token-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = identityTokenPath(path.join(ROOT, 'state'));
const argv = new Set(process.argv.slice(2));
const mask = (t) => `${t.slice(0, 4)}…${t.slice(-4)}`;

if (argv.has('--rotate')) {
  const old = readIdentityTokenFile(file);
  if (old) {
    const backup = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    fs.renameSync(file, backup);
    console.log(`旧票已备份：${path.basename(backup)}`);
  }
  const { token } = ensureIdentityToken(file);
  console.log(`已签发新票：${mask(token)}`);
  console.log(`路径：${path.relative(ROOT, file)}（0600）`);
  console.log('注意：轮换后所有还在跑的会话立刻换票，旧票当场失效（这是有意的）。');
  process.exit(0);
}

const existing = readIdentityTokenFile(file);
if (argv.has('--show')) {
  console.log(existing ? `票存在：${mask(existing)}` : '没有票（她目前只能在自己被叫醒的窗口里说话）');
  process.exit(0);
}

const { token, created } = ensureIdentityToken(file);
console.log(created ? `已签发：${mask(token)}` : `票已存在：${mask(token)}（未改动）`);
console.log(`路径：${path.relative(ROOT, file)}（0600）`);
console.log('生效范围：config.allow 白名单内的群/私聊；配额默认 每场所 6 次/时、15 次/日，全局 10 次/时。');
console.log('桥接无需重启：读取器按 mtime 热加载。MCP 侧要等 DSH 重连后才认这张票。');
