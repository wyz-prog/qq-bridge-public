#!/usr/bin/env node
// 小浣熊客户端换号器：只换 agent\config\auth.json（登录态所在），不发验证码
// 用法:
//   node scripts/raccoon-switch.mjs --list
//   node scripts/raccoon-switch.mjs --use "RaccoonAva (6281)"     # 只换文件
//   node scripts/raccoon-switch.mjs --use "RaccoonAva (6281)" --open   # 换号并启动客户端
import fs from 'node:fs';
import path from 'node:path';
import { execSync, spawn } from 'node:child_process';

const AUTH = '/home/user\\.office-raccoon\\agent\\config\\auth.json';
const STORE = '/srv/\RaccoonWork-profiles\\auth';
const EXE = '/srv/\RaccoonWork\\商汤小浣熊.exe';
const PROC = '商汤小浣熊';

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };

function running() {
  try {
    const out = execSync(`tasklist /FI "IMAGENAME eq ${PROC}.exe" /FO CSV /NH`, { encoding: 'utf8', windowsHide: true });
    return out.includes(PROC);
  } catch { return false; }
}

function killClient() {
  execSync(`"${process.env.SystemRoot}\\System32\\taskkill.exe" /F /IM "${PROC}.exe" /T`, { stdio: 'ignore' });
  // 等端口/文件句柄释放
  const t0 = Date.now();
  while (running() && Date.now() - t0 < 15000) { execSync('powershell -NoProfile -Command "Start-Sleep -Milliseconds 400"', { windowsHide: true }); }
}

if (has('--list') || args.length === 0) {
  console.log('可用账号快照:');
  if (!fs.existsSync(STORE)) { console.log('  目录不存在: ' + STORE); process.exit(0); }
  const cur = (() => { try { return JSON.parse(fs.readFileSync(AUTH, 'utf8')).access_token; } catch { return ''; } })();
  for (const f of fs.readdirSync(STORE).filter(f => f.endsWith('.json') && !f.startsWith('_'))) {
    const tok = JSON.parse(fs.readFileSync(path.join(STORE, f), 'utf8')).access_token;
    console.log(`  ${f.replace(/\.json$/, '')}${tok === cur ? '   <== 当前使用中' : ''}`);
  }
  console.log(`\n当前 auth.json 存在: ${fs.existsSync(AUTH)}  客户端运行中: ${running()}`);
  process.exit(0);
}

const target = val('--use');
if (!target) { console.error('缺少 --use "<账号名>"'); process.exit(2); }

const src = path.join(STORE, `${target}.json`);
if (!fs.existsSync(src)) { console.error(`找不到快照: ${src}`); process.exit(3); }

if (running()) {
  console.log('客户端正在运行，先关闭...');
  killClient();
  if (running()) { console.error('关闭失败，请手动退出客户端'); process.exit(4); }
  console.log('已关闭');
}

// 备份当前登录态
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const liveBackup = path.join(STORE, `_live-${stamp}.json`);
if (fs.existsSync(AUTH)) { fs.copyFileSync(AUTH, liveBackup); }

fs.copyFileSync(src, AUTH);
console.log(`已切换登录态 -> ${target}`);
console.log(`  原登录态备份: ${liveBackup}`);

if (has('--open')) {
  console.log('启动客户端...');
  spawn(EXE, [], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  console.log('已启动（窗口会出现在桌面）');
}