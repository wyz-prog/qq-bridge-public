#!/usr/bin/env node
// 看她现在在哪儿 / 手动接管或放手。
// 用法：node scripts/self-presence.mjs [status|claim <key>|release <key>]
import path from 'node:path';
import { claim, describePresence, presencePath, release, whoIsThere } from '../src/self/self-presence-lib.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1'), '..');
const file = presencePath(path.join(ROOT, 'state'));
const [cmd = 'status', arg] = process.argv.slice(2);

if (cmd === 'status') {
  console.log(describePresence(whoIsThere(file)));
  process.exit(0);
}
if (cmd === 'claim') {
  if (!arg) { console.error('要 key，例如 group:<group-id>'); process.exit(2); }
  const r = claim(file, arg);
  console.log(r.ok ? `已接管：${arg}` : `接不了：现在在 ${r.holder}（还剩 ${r.remainingSec}s）`);
  process.exit(r.ok ? 0 : 1);
}
if (cmd === 'release') {
  console.log(release(file, arg) ? `已放手：${arg}` : `没放手：${arg} 现在没在跑`);
  process.exit(0);
}
console.error('用法：status | claim <key> | release <key>');
process.exit(2);
