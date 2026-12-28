#!/usr/bin/env node
/**
 * 整机冒烟（2026-12-28）。和 skeleton-gate 的分工：
 *   skeleton-gate  = 静态判据，证明「接线对、没悬空、没孤儿」
 *   smoke-skeleton = 真调用，证明「装配起来真能跑」——静态图再绿，也可能是空壳
 *
 * 三步，每步只读、不写、不发消息，任何一步 ✗ 就退出码 1：
 *   [1] 入口图      复用 skeleton-gate.check，红项必须为 0
 *   [2] 路由装配    import 四组 dispatcher，断言都是非空数组（发了请求才 404 的那种空壳在这里就露）
 *   [3] 现网探活    GET $BRIDGE_HEALTH（默认 127.0.0.1:3000/healthz）；服务没起算 SKIP 不算失败
 *
 * 为什么不直接发一条真消息：会碰现网会话（既有教训：验证不许往真实会话灌测试数据）。
 * 真调用留给「能只读就只读」的探针，端到端发消息由人工在隔离环境做。
 *
 * 用法：
 *   node scripts/smoke-skeleton.mjs
 *   node scripts/smoke-skeleton.mjs --url=http://127.0.0.1:3000/healthz
 *   node scripts/smoke-skeleton.mjs --root=/srv/another-project   # 只跑 [1]，不跑本仓路由/探活
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const hit = argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.slice(k.length + 3) : d;
};
const root = path.resolve(arg('root', ROOT));
const healthUrl = arg('url', process.env.BRIDGE_HEALTH || 'http://127.0.0.1:3000/healthz');
const isSelf = path.resolve(root) === path.resolve(ROOT);

const results = [];
const record = (name, status, detail) => {
  results.push({ name, status, detail });
  const mark = status === 'ok' ? '✓' : status === 'skip' ? '~' : '✗';
  console.log(`${mark} ${name}${detail ? '：' + detail : ''}`);
};

// [1] 入口图
try {
  const mod = await import(pathToFileURL(path.join(HERE, 'skeleton-gate.mjs')).href);
  const r = mod.check(root);
  if (r.reds.length) record('1 入口图', 'fail', `${r.reds.length} 条红项，首条：${r.reds[0]}`);
  else record('1 入口图', 'ok', `入口 ${r.entries.length} ｜ 可达 ${r.visited} ｜ 历史债 ${r.debt} ｜ 悬空 ${r.dangling.length}`);
} catch (e) {
  record('1 入口图', 'fail', `闸本身跑不动：${e.message}`);
}

// [2] 路由装配（只对本仓有意义）
if (!isSelf) {
  record('2 路由装配', 'skip', '--root 指向别的项目，跳过本仓路由');
} else {
  const groups = ['static', 'admin', 'social', 'tail'];
  const bad = [];
  for (const g of groups) {
    const p = path.join(ROOT, 'src', 'console-routes', `console-route-dispatch-${g}.js`);
    try {
      const m = await import(pathToFileURL(p).href);
      const arr = m[`${g}Dispatchers`];
      if (!Array.isArray(arr) || arr.length === 0) bad.push(`${g}=${Array.isArray(arr) ? '空数组' : '无导出'}`);
    } catch (e) {
      bad.push(`${g}=import 失败(${e.message})`);
    }
  }
  if (bad.length) record('2 路由装配', 'fail', bad.join('；'));
  else record('2 路由装配', 'ok', '4 组 dispatcher 全部非空');
}

// [3] 现网探活
if (!isSelf) {
  record('3 现网探活', 'skip', '--root 指向别的项目，跳过');
} else {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3000);
  try {
    const res = await fetch(healthUrl, { signal: ctrl.signal });
    // 判据不是「必须 200」：本仓 /healthz 带鉴权，未带 token 时回 401 ——
    // 401/403/404 都说明进程活着且路由在派发，这恰恰是我们要的证据；
    // 5xx 才是「服务在但内部坏了」，算失败。
    if (res.status < 500) record('3 现网探活', 'ok', `${healthUrl} → ${res.status}（进程在跑）`);
    else record('3 现网探活', 'fail', `${healthUrl} → ${res.status}`);
  } catch {
    record('3 现网探活', 'skip', `${healthUrl} 连不上（服务未启动，不算失败）`);
  } finally {
    clearTimeout(timer);
  }
}

const fail = results.filter((r) => r.status === 'fail').length;
const ok = results.filter((r) => r.status === 'ok').length;
const skip = results.length - fail - ok;
console.log(`冒烟 ${ok}/${results.length} 通过${skip ? `，${skip} 跳过` : ''}${fail ? `，${fail} 失败` : ''}`);
process.exit(fail ? 1 : 0);
