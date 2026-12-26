// 守住「ym-computer-use 空壳」经验（11-24）：市场里的 Computer Use 技能可能只是说明书，
// 执行体在外部 driver，本机没装就永远用不了。装 skill ≠ 装能力。
// 静态守门：Skill 若自称提供 computer_use 能力，必须给出其中一个实体——
//   (a) scripts/ 里有可执行脚本，或 (b) 配置里挂了对应 MCP 工具白名单。
// 两者都没有就是空壳，测试变红，提醒下次装之前先验货。
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

let pass = 0;
let fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✅ ${name}${extra ? ' — ' + extra : ''}`); }
  else { fail += 1; console.error(`  ❌ ${name}${extra ? ' — ' + extra : ''}`); }
};

console.log('## ym-computer-use 技能验货（11-24）');
{
  const skillDir = path.join(os.homedir(), '.workbuddy', 'skills', 'ym-computer-use');
  const md = await readFile(path.join(skillDir, 'SKILL.md'), 'utf8').catch(() => '');
  ok(Boolean(md), '技能文档存在');
  const scripts = await readdir(path.join(skillDir, 'scripts')).catch(() => []);
  const realScripts = scripts.filter((f) => /\.(mjs|js|py|sh)$/.test(f));
  console.log(`     scripts/: ${realScripts.length ? realScripts.join(', ') : '(空)'}`);
  // 关键：本机有没有真正的执行体？ windows-mcp 白名单在 ~/.workbuddy/mcp.json。
  const mcp = await readFile(path.join(os.homedir(), '.workbuddy', 'mcp.json'), 'utf8').catch(() => '');
  const hasDriver = /windows-mcp/.test(mcp) && /Snapshot/.test(mcp) && /ControlStatus/.test(mcp);
  ok(realScripts.length > 0 || hasDriver, '有实体执行体（skill 脚本 或 windows-mcp 白名单）', hasDriver ? '走 windows-mcp' : '无');
  // SKILL.md 若通篇讲 computer_use 而没有指向 driver，就是纯说明书，应提示。
  const mentionsComputerUse = /computer[_ ]use/i.test(md);
  const mentionsDriver = /windows-mcp|cua-driver|driver/i.test(md) || hasDriver;
  ok(!mentionsComputerUse || mentionsDriver, '讲 computer_use 时同时指明执行体来源');
}

console.log(`\n结果：${pass} 通过，${fail} 失败`);
if (fail > 0) process.exit(1);
