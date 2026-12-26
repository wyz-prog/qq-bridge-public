#!/usr/bin/env node
// 角色「工具白名单」的判据测试（2026-12-12，N19）
// 为什么要有：tools 字段本身只是张纸，纸上的字能不能挡住调用才是边界。
// 判据口径（社区）：Microsoft 最小权限要求"按角色绑定显式工具"，AppSentinels 的 MCP 实践是
// "默认拒绝 + 白名单"，Anthropic 要求工具集最小且不重叠。三者合起来就是这里的 10 条断言。
// 环境无关：临时配置写 os.tmpdir()，不读本机状态，CI 与本地同一份结果。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SCRIPT = path.join(ROOT, 'scripts', 'role-check.mjs');
const CFG = path.join(ROOT, 'config', 'roles.json');
const real = JSON.parse(fs.readFileSync(CFG, 'utf8'));
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'role-tools-'));

let pass = 0;
let fail = 0;
let seq = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label} ${extra}`); }
};

/** cfg 给了就落成临时清单并指给角色判定脚本，避免动真配置。 */
function run(args, cfg) {
  const env = { ...process.env };
  if (cfg) {
    const p = path.join(tmpDir, `roles-${++seq}.json`);
    fs.writeFileSync(p, JSON.stringify(cfg, null, 2), 'utf8');
    env.ROLES_FILE = p;
  }
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}
const clone = () => JSON.parse(JSON.stringify(real));

console.log('\n【角色工具白名单】');

// ① 真清单：每个角色都有工具，matrix 全绿（有角色漏配 tools 会在这里红）
const m = run(['--matrix', '--json']);
let mj = {};
try { mj = JSON.parse(m.out); } catch { /* 解析失败下面按红处理 */ }
ok('真清单 matrix 全绿', m.code === 0 && mj.ok === true, m.out.split('\n')[0]);
ok('每个角色都声明了 tools', (mj.roles || []).every((r) => r.tools > 0), JSON.stringify((mj.roles || []).map((r) => `${r.name}:${r.tools}`)));

// ② 越权：sub 不该能跑任意脚本（一次性子会话只该读、不该动桥接主程序）
const r2 = run(['--role', 'sub', '--tool', 'script:bridge']);
ok('sub 调 script:bridge 被拒（exit 2）', r2.code === 2 && /工具白名单/.test(r2.out), r2.out);

// ③ 通配：mcp 服务器级 * 要能命中该服务器的具体工具
const r3 = run(['--role', 'kb', '--tool', 'mcp:kb-library:kb_read']);
ok('kb 通配命中 mcp:kb-library:kb_read（exit 0）', r3.code === 0, r3.out);

// ④ 同服务器但未列出的工具仍要拒：白名单不是"这个服务器全放行"
const r4 = run(['--role', 'sub', '--tool', 'mcp:kb-library:kb_write']);
ok('sub 调未列出的 kb_write 被拒（exit 2）', r4.code === 2, r4.out);

// ⑤ main 的 '*' 表示全部
const r5 = run(['--role', 'main', '--tool', 'script:anything-at-all']);
ok("main 的 '*' 放行任意合法工具", r5.code === 0, r5.out);

// ⑥ 默认拒绝：角色没声明 tools 字段就不许调，不是"没写就算全放行"
const noTools = clone();
delete noTools.roles.sub.tools;
const r6 = run(['--role', 'sub', '--tool', 'fs:write'], noTools);
ok('未声明 tools 的角色默认拒绝（exit 2）', r6.code === 2, r6.out);
const r6b = run(['--matrix', '--json'], noTools);
ok('未声明 tools 会在 matrix 里点名（exit 1）', r6b.code === 1 && /未声明 tools/.test(r6b.out), r6b.out.split('\n')[0]);

// ⑦ 未知角色给 exit 3（配置问题），不与"越界 exit 2"混为一谈
const r7 = run(['--role', 'ghost', '--tool', 'fs:write']);
ok('未知角色 exit 3', r7.code === 3, r7.out);

// ⑧ 空清单：写了但什么工具都不给，matrix 要提醒"确认是有意的"
const empty = clone();
empty.roles.sub.tools = [];
const r8 = run(['--matrix', '--json'], empty);
ok('tools 空清单在 matrix 里被点名', r8.code === 1 && /空清单/.test(r8.out), r8.out.split('\n')[0]);

// ⑨ 名字合法性：乱写一个不存在的命名空间，等于边界没写清，matrix 要报
const bogus = clone();
bogus.roles.sub.tools = ['shell:run'];
const r9 = run(['--matrix', '--json'], bogus);
ok('工具名不认识会被点名', r9.code === 1 && /工具名不认识/.test(r9.out), r9.out.split('\n')[0]);
const r9b = run(['--role', 'sub', '--tool', 'bridge']);
ok('查询用错名字给 exit 3（不是越界 2）', r9b.code === 3, r9b.out);

// ⑩ 两张表不互相顶替：有 fs:write 也不代表能写白名单外的文件
const r10 = run(['--role', 'sub', '--tool', 'fs:write', '--file', 'src/bridge.js']);
ok('工具允许但路径越界，整体仍拒（exit 2）', r10.code === 2 && /src\/bridge\.js/.test(r10.out), r10.out);

fs.rmSync(tmpDir, { recursive: true, force: true });
console.log(`\n${fail ? '✗' : '✓'} 角色工具白名单 ${pass}/${pass + fail} 通过`);
process.exit(fail ? 1 : 0);
