// 函数搬出：handleProcessVerdict（原 src/bridge.js L13197~L13235，共 39 行）
// 依赖显式注入；main 作用域的 let 走 getter，避免按值捕获旧状态。
import { describeProcessTarget } from './bridge-pure-utils-misc.js';
import { EXE } from './lib-exe.mjs';
export function createHandleProcessVerdict(deps) {
  const PROC_NO = deps.PROC_NO;
  const PROC_REQ_FILE = deps.PROC_REQ_FILE;
  const PROC_YES = deps.PROC_YES;
  const execFileSync = deps.execFileSync;
  const fs = deps.fs;
  const log = deps.log;
  const readProcessRequest = deps.readProcessRequest;
  const sendToQQ = deps.sendToQQ;

  return async function handleProcessVerdict(text, key) {
  const req = readProcessRequest();
  if (!req) return false;
  if (Date.now() - Number(req.ts || 0) > 10 * 60 * 1000) {
    try { fs.rmSync(PROC_REQ_FILE, { force: true }); } catch { /* ignore */ }
    return false;
  }
  const t = String(text || '').trim();
  if (!PROC_YES.test(t) && !PROC_NO.test(t)) return false;
  try { fs.rmSync(PROC_REQ_FILE, { force: true }); } catch { /* ignore */ }
  if (PROC_NO.test(t)) {
    log(`[process-approval] 老大拒绝：${describeProcessTarget(req)}`);
    await sendToQQ(key, '好，不杀。');
    return true;
  }
  const pid = Number(req.pid || 0);
  const nm = String(req.name || '').trim();
  if (!pid && !nm) {
    await sendToQQ(key, '这张申请单里没有 PID 也没有进程名，没法执行。让她重新申请一次。');
    return true;
  }
  const args = pid ? ['/PID', String(pid), '/F'] : ['/IM', nm, '/T', '/F'];
  let out = '';
  let ok = true;
  try {
    out = String(execFileSync(EXE('taskkill'), args, {
      encoding: 'utf8', timeout: 15000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    }) || '');
  } catch (error) {
    ok = false;
    const e = error ?? {};
    out = `${String(e.stdout || '')}${String(e.stderr || '')}`.trim() || String(e.message || e);
  }
  log(`[process-approval] 老大同意，taskkill ${args.join(' ')} → ${ok ? 'ok' : 'failed'}: ${out.slice(0, 200)}`);
  await sendToQQ(key, ok
    ? `✅ 已经结束了 ${describeProcessTarget(req)}。`
    : `❌ 没能结束 ${describeProcessTarget(req)}：\n${out.slice(0, 300)}`);
  return true;
  };
}


