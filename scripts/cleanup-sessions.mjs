// 低风险会话清理：删除空会话 + 探针/测试临时会话
// 记忆已沉淀至 state/memory-library，删 sessions 不丢记忆。
// 删除前先备份到 state/_cleanup-backup/<date>/，确保可逆。
//
// 用法：
//   node scripts/cleanup-sessions.mjs            # 预览（只打印清单，不删）
//   node scripts/cleanup-sessions.mjs --exec     # 备份 + 删除 + 报告
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.env.USERPROFILE || '/home/user';
const SESSIONS = path.join(ROOT, '.dsh', 'sessions');
const DIGEST = 'state/session-digest.jsonl';
const BACKUP_ROOT = path.join('state', '_cleanup-backup');

const lines = fs.readFileSync(DIGEST, 'utf8').split('\n').filter((l) => l.trim());
const sessions = lines.map((l) => JSON.parse(l));

// 批次 A（低风险，可删）：
//  ① 空会话：无任何用户/助手消息
//  ② 探针/测试临时会话：group 名带 probe- / self-test / test-workspace
const isEmpty = (s) => (s.nUser || 0) === 0 && (s.nAssistant || 0) === 0;
const isProbe = (s) =>
  /probe-|self-test|test-workspace/i.test(s.group || '');

const targets = sessions.filter((s) => isEmpty(s) || isProbe(s));

// 按桶分组统计
const byBucket = {};
let totalBytes = 0;
for (const s of targets) {
  const b = (s.group || '_unknown').replace(/^C-Users-user-/, '').replace(/^D-/, 'D:/').replace(/-/g, '/');
  byBucket[b] = (byBucket[b] || 0) + 1;
  totalBytes += Number(s.bytes || 0);
}

console.log(`会话总数: ${sessions.length}`);
console.log(`待删(低风险): ${targets.length}`);
console.log(`预计回收体积: ${(totalBytes / 1024 / 1024).toFixed(1)} MB`);
console.log('按桶分布:');
for (const [k, v] of Object.entries(byBucket).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${v.toString().padStart(3)}  ${k}`);
}

const EXEC = process.argv.includes('--exec');
if (!EXEC) {
  console.log('\n[预览模式] 未执行删除。加 --exec 才真正备份并删除。');
  process.exit(0);
}

// 执行：备份 + 删除
const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const backupDir = path.join(BACKUP_ROOT, date);
fs.mkdirSync(backupDir, { recursive: true });

let done = 0;
let failed = 0;
for (const s of targets) {
  // 真实 sessions 目录名带 `--` 包裹（DSH 转义），digest 的 group 字段不带，需补上并兼容
  let src = path.join(SESSIONS, `--${s.group}--`, s.dir);
  if (!fs.existsSync(src)) {
    const alt = path.join(SESSIONS, s.group, s.dir);
    if (fs.existsSync(alt)) src = alt;
    else continue;
  }
  const rel = path.join(s.group, s.dir);
  const dst = path.join(backupDir, rel);
  try {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true });
    fs.rmSync(src, { recursive: true, force: true });
    done += 1;
  } catch (e) {
    failed += 1;
    console.error(`  ✗ 失败 ${rel}: ${e.message}`);
  }
}
console.log(`\n[执行完成] 删除 ${done} 个，失败 ${failed} 个`);
console.log(`备份位置: ${path.resolve(backupDir)}`);
console.log('（如需恢复：把备份目录里的 <group>/<dir> 移回 .dsh/sessions/ 对应位置）');
