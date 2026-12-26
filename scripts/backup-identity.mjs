// 人格/记忆文件备份器（2026-12-13）
// 为什么有这个脚本：15:42 那次手写备份把 room 和 bridge 两份「我们的记忆.md」按原名拷进同一目录，
// Copy-Item 静默覆盖——room 的 11314 B 原件被 bridge 的 11144 B 盖掉，事后无法 verify。
// 这不是改动激不激进的问题，是备份本身没做唯一命名。所以把规矩固化成代码：
//   ① 每个文件按「源标识-原名」落盘，两个同名文件不会互相覆盖；
//   ② 目标已存在一律报 CONFLICT 并跳过，绝不静默覆盖；
//   ③ 写 manifest.json（含 sha256），事后能证明备份里到底是哪一版。
// 用法：node scripts/backup-identity.mjs [--dir <目录>]

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

const HOME = process.env.USERPROFILE || os.homedir();
const ROOT = 'D:/qq-bridge';

// 与 sync-identity-core.mjs 的 TARGETS 保持同一份清单（改那边记得改这边）
const FILES = [
  { name: 'persona.md', file: path.join(HOME, '.dsh', 'worlds', 'default', 'persona.md') },
  { name: '小鲸鱼.md', file: path.join(ROOT, 'roles', '小鲸鱼.md') },
  { name: 'wechat-AGENTS.md', file: path.join(HOME, 'Documents', 'deepseek-harness', 'wechat-workspace', 'AGENTS.md') },
  { name: '我们的记忆-room.md', file: path.join(HOME, '.dsh', 'worlds', 'default', 'room', '我们的记忆.md') },
  { name: '我们的记忆-bridge.md', file: path.join(ROOT, 'state', 'agents', '我们的记忆.md') },
  { name: '我是谁.md', file: path.join(HOME, '.dsh', 'worlds', 'default', 'room', '我是谁.md') },
  // 单一源：改这三个才算真改，sync 会拿它们覆盖上面五处
  { name: 'src-身份内核.md', file: path.join(ROOT, 'identity', '小吉-身份内核.md') },
  { name: 'src-能力内核.md', file: path.join(ROOT, 'identity', '小吉-能力内核.md') },
  { name: 'src-事实内核.md', file: path.join(ROOT, 'identity', '小吉-事实内核.md') },
];

const dirArgIdx = process.argv.indexOf('--dir');
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 13);
const dir = dirArgIdx > 0 && process.argv[dirArgIdx + 1]
  ? path.resolve(process.argv[dirArgIdx + 1])
  : path.join(ROOT, 'state', 'backups', `identity-${stamp}`);

fs.mkdirSync(dir, { recursive: true });

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
const manifest = { at: new Date().toISOString(), dir, files: [], conflicts: [], missing: [] };

for (const { name, file } of FILES) {
  if (!fs.existsSync(file)) { manifest.missing.push({ name, file }); console.log(`MISSING  ${name}  ${file}`); continue; }
  const target = path.join(dir, name);
  if (fs.existsSync(target)) {
    manifest.conflicts.push({ name, file });
    console.log(`CONFLICT ${name} 已存在，跳过（不覆盖）`);
    continue;
  }
  const buf = fs.readFileSync(file);
  fs.writeFileSync(target, buf);
  manifest.files.push({ name, src: file, bytes: buf.length, sha256: sha256(buf) });
  console.log(`OK       ${name}  ${buf.length} B  sha=${sha256(buf)}`);
}

fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(`\n目录 ${dir}｜拷入 ${manifest.files.length}｜冲突 ${manifest.conflicts.length}｜缺失 ${manifest.missing.length}｜manifest.json 已写`);