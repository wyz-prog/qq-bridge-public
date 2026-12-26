#!/usr/bin/env node
/**
 * 豆包客户端应用分身管理器
 * - 每个账号一个独立 user-data-dir（独立登录态、独立 CDP 端口）
 * - 固化白屏修复参数：--no-sandbox --disable-gpu --in-process-gpu --disable-direct-composition
 * - 签名由客户端页面 JS 自动生成（a_bogus/msToken/fp），无需逆向
 *
 * 用法:
 *   node scripts/doubao-multi.mjs start <n>         启动 n 个实例（默认 2），端口 9446/9447/...
 *   node scripts/doubao-multi.mjs status           列出所有实例 CDP 状态 + 设备指纹
 *   node scripts/doubao-multi.mjs stop             关闭所有分身实例
 */
import { spawn, execSync } from 'node:child_process';
import http from 'node:http';

const APP = '/srv/\Doubao\\app\\Doubao.exe';
const CWD = '/srv/\Doubao\\app';
const BASE_PORT = 9446;
const PROFILE_ROOT = '/srv/\Doubao\\profiles';
const FIX_ARGS = ['--no-sandbox', '--disable-gpu', '--in-process-gpu', '--disable-direct-composition', '--remote-allow-origins=*'];

const sleep = ms => new Promise(r => setTimeout(r, ms));
const detect = () => process.platform === 'win32';

function httpGet(port, path) {
  return new Promise((res, rej) => {
    http.get({ host: '127.0.0.1', port, path, timeout: 4000 }, r => {
      let s = ''; r.on('data', d => s += d); r.on('end', () => { try { res(JSON.parse(s)); } catch { rej(new Error('bad json')); } });
    }).on('error', rej).on('timeout', function () { this.destroy(); rej(new Error('timeout')); });
  });
}

function profiles() {
  try { return execSync(`dir /b "${PROFILE_ROOT}"`, { encoding: 'utf8', shell: 'cmd.exe' }).split(/\r?\n/).filter(Boolean); }
  catch { return []; }
}

function slots(n) {
  const dirs = [];
  for (let i = 0; i < n; i++) {
    const name = `ac${i + 1}`;
    const dir = `${PROFILE_ROOT}\\${name}`;
    // 豆包有单实例锁：第一个实例必须走默认 profile（不传 --user-data-dir），
    // 才能和第二个独立 profile 共存；两个都传 --user-data-dir 时后起的会被锁挡掉。
    dirs.push({ name, dir, port: BASE_PORT + i, useDefault: i === 0 });
  }
  return dirs;
}

async function waitPort(port, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { await httpGet(port, '/json/version'); return true; } catch { /* 还没起来 */ }
    await sleep(400);
  }
  return false;
}

async function start(n) {
  // 每个账号固定槽位 ac1/ac2...，端口 9446/9447...，与 status 一一对应
  // 关键：两个冷启动时后者抢到单实例锁、前者直接退出；实测先起独立 profile、
  // 再补起默认 profile 才能双开共存。且每个都要等 CDP 端口就绪再起下一个。
  const ordered = [...slots(n)].sort((a, b) => Number(a.useDefault) - Number(b.useDefault));
  for (const d of ordered) {
    if (!d.useDefault) execSync(`if not exist "${d.dir}" mkdir "${d.dir}"`, { shell: 'cmd.exe' });
    const args = [...FIX_ARGS, `--remote-debugging-port=${d.port}`];
    if (!d.useDefault) args.push(`--user-data-dir=${d.dir}`);
    // detached + 独立进程组：宿主会话结束不会被带走
    const child = spawn(APP, args, { cwd: CWD, detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    const ready = await waitPort(d.port);
    console.log(`[start] 实例 ${d.name} port=${d.port} profile=${d.useDefault ? '默认' : d.dir} pid=${child.pid} ${ready ? '就绪' : '未就绪（可能被单实例锁挡）'}`);
  }
}

async function status() {
  const list = profiles();
  console.log(`发现 ${list.length} 个 profile: ${list.join(', ')}`);
  const n = Math.max(2, Math.min(5, Number(process.argv[3]) || 2));
  for (const d of slots(n)) {
    const tag = `profile=${d.useDefault ? '默认' : d.dir}`;
    try {
      const ver = await httpGet(d.port, '/json/version');
      const ts = await httpGet(d.port, '/json/list');
      const pages = ts.filter(t => t.type === 'page').map(t => (t.url || '(空)').slice(0, 60));
      console.log(`\n[实例 ${d.name}] port=${d.port} ${tag} ✓`);
      console.log(`  引擎: ${(ver['Browser'] || '').slice(0, 50)}`);
      for (const p of pages) console.log(`  页面: ${p}`);
    } catch {
      console.log(`\n[实例 ${d.name}] port=${d.port} ${tag} ✗ 未启动`);
    }
  }
}

function stop() {
  try {
    execSync('taskkill /F /IM Doubao.exe /T', { shell: 'cmd.exe', stdio: 'pipe' });
    console.log('[stop] 已关闭所有豆包进程');
  } catch { console.log('[stop] 无运行中的豆包进程'); }
}

const cmd = process.argv[2] || 'status';
const arg = process.argv[3];
if (cmd === 'start') await start(Math.max(1, Math.min(5, Number(arg) || 2)));
else if (cmd === 'status') await status();
else if (cmd === 'stop') stop();
else console.log('用法: start <n> | status | stop');
