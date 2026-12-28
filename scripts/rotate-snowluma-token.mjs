#!/usr/bin/env node
/**
 * 轮换 SnowLuma 的 OneBot HTTP accessToken —— 一条命令做完，不留半截状态。
 *
 * 为什么必须一条命令做完：
 *   SnowLuma 的 OneBot 服务**只在启动时**读 config/onebot_<QQ>.json，改文件不会热生效；
 *   而桥接对 config.json 是热重载的。只改文件的结果是桥接立刻换新 token、SnowLuma 还认旧的
 *   → 发送 / 查询全部 401（2026-11-20 16:07 那次轮换就是这么坏的：16:15 起 unauthorized）。
 *
 * 步骤：备份 → 改写两份配置 → 重启 SnowLuma（launcher.bat 约 5 秒自动拉起）
 *      → 用新 token 实测 get_login_info → 失败自动回滚并再重启一次。
 * 桥接不用重启：它监听 config.json 变更，会自己热重载。
 *
 * 用法：
 *   node scripts/rotate-snowluma-token.mjs             # 正式轮换
 *   node scripts/rotate-snowluma-token.mjs --dry-run   # 只打印将要改的文件，不落盘
 *   node scripts/rotate-snowluma-token.mjs --timeout=120
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { readOneBotTokens } from '../src/snowluma-conn.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const BRIDGE_CFG = path.join(ROOT, 'config.json');
const BACKUP_ROOT = 'D:/agent-data/_backup';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const timeoutMs = (Number(args.find((a) => a.startsWith('--timeout='))?.split('=')[1]) || 90) * 1000;

const log = (msg) => console.log(msg);
const mask = (t) => (t ? `${t.slice(0, 4)}…${t.slice(-3)}（${t.length} 位）` : '(空)');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

/** 找出当前服务端在用的那份 onebot_<QQ>.json：以 token 值反查，而不是猜账号。 */
function locateAccountConfig(homeDir, token) {
  const hit = readOneBotTokens(homeDir).find((e) => e.http && e.http.token === token);
  if (!hit) throw new Error(`在 ${homeDir}/config 下找不到使用当前 token 的 onebot_<QQ>.json，已中止（不乱猜账号）`);
  return hit;
}

/** 把 from 替换成 to；返回各文件替换次数，用于确认真的改到了。 */
function replaceToken(files, from, to) {
  const counts = {};
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    const n = text.split(from).length - 1;
    counts[f] = n;
    if (n === 0) throw new Error(`${f} 里没有当前 token，已中止（可能已被别处改过）`);
  }
  if (dryRun) return counts;
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    fs.writeFileSync(f, text.split(from).join(to), 'utf8');
  }
  return counts;
}

function pidOnPort(port) {
  try {
    const out = execSync('netstat -ano -p TCP', { encoding: 'utf8', windowsHide: true });
    const line = out.split(/\r?\n/).find((l) => l.includes(`:${port} `) && /LISTENING/i.test(l));
    if (!line) return null;
    const pid = Number(line.trim().split(/\s+/).pop());
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function assertIsSnowLuma(pid) {
  const cmd = execSync(
    `powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine"`,
    { encoding: 'utf8' }
  ).trim();
  if (!/snowluma/i.test(cmd) || !/index\.mjs/i.test(cmd)) {
    throw new Error(`端口 3000 的进程不是 SnowLuma（pid=${pid}，命令行：${cmd.slice(0, 120)}），拒绝杀它`);
  }
  return cmd;
}

async function probe(httpUrl, token) {
  try {
    const res = await fetch(`${httpUrl.replace(/\/+$/, '')}/get_login_info`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: '{}',
      signal: AbortSignal.timeout(5000)
    });
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok && body.status === 'ok', status: res.status, wording: body?.wording ?? '' };
  } catch (error) {
    return { ok: false, error: error?.message ?? String(error) };
  }
}

/** 结束 SnowLuma 主进程，等 launcher.bat 的循环把它重新拉起（会自动读新配置）。 */
async function restartSnowLuma(httpUrl, token, label) {
  const pid = pidOnPort(3000);
  if (pid) {
    assertIsSnowLuma(pid);
    log(`   结束 SnowLuma pid=${pid}，等 launcher.bat 自动拉起…`);
    execSync(`taskkill /PID ${pid} /F`, { stdio: 'ignore' });
  } else {
    log('   3000 端口没有监听进程，直接等它被拉起…');
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(2000);
    const r = await probe(httpUrl, token);
    if (r.ok) {
      log(`   ✅ ${label}：SnowLuma 已重启并用该 token 通过鉴权`);
      return true;
    }
  }
  log(`   ❌ ${label}：${Math.round(timeoutMs / 1000)} 秒内仍无法通过鉴权（最后状态：${JSON.stringify(r)})`);
  return false;
}

async function main() {
  const cfg = readJson(BRIDGE_CFG);
  const oldToken = String(cfg.snowluma?.accessToken ?? '');
  if (!oldToken) throw new Error('config.json 里没有 snowluma.accessToken，无从轮换');
  const homeDir = cfg.snowluma?.homeDir || 'D:/SnowLuma/snowluma';
  const httpUrl = cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000';

  const account = locateAccountConfig(homeDir, oldToken);
  const files = [BRIDGE_CFG, account.file];
  log(`当前 token：${mask(oldToken)}（账号 ${account.uin}）`);
  log(`将改写：\n   ${files.join('\n   ')}`);

  let newToken = crypto.randomBytes(32).toString('base64url');
  while (newToken === oldToken) newToken = crypto.randomBytes(32).toString('base64url');

  if (dryRun) {
    const counts = replaceToken(files, oldToken, newToken);
    log('--dry-run：未落盘。各文件命中次数：' + Object.entries(counts).map(([f, n]) => `${path.basename(f)}=${n}`).join('，'));
    return;
  }

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 13);
  const bakDir = path.join(BACKUP_ROOT, `token-rotate-${stamp}`);
  fs.mkdirSync(bakDir, { recursive: true });
  for (const f of files) fs.copyFileSync(f, path.join(bakDir, path.basename(f) + '.bak'));
  log(`备份：${bakDir}`);

  const counts = replaceToken(files, oldToken, newToken);
  log('已写入新 token：' + Object.entries(counts).map(([f, n]) => `${path.basename(f)}=${n}`).join('，'));
  log(`新 token：${mask(newToken)}（桥接会在 1~2 秒内热重载 config.json）`);

  if (await restartSnowLuma(httpUrl, newToken, '新 token 验证')) {
    log('\n完成：SnowLuma 与桥接现在一致，发送/查询应已恢复。');
    return;
  }

  log('\n⚠️ 新 token 未被接受，开始回滚…');
  for (const f of files) fs.copyFileSync(path.join(bakDir, path.basename(f) + '.bak'), f);
  log('   已还原两份配置');
  const ok = await restartSnowLuma(httpUrl, oldToken, '回滚验证');
  if (!ok) {
    log('❌ 回滚后仍连不上 SnowLuma。配置已还原，请手动检查 SnowLuma 是否在运行（launcher.bat）。');
    process.exit(1);
  }
  log('✅ 已回滚到原 token，通道恢复。轮换失败原因请查 SnowLuma 日志。');
  process.exit(1);
}

main().catch((error) => {
  console.error(`❌ ${error?.message ?? error}`);
  process.exit(1);
});
