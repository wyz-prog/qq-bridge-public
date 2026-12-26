// 杂项管家（butler）端点：GET /api/butler/latest、GET /api/butler/report、POST /api/butler/run。
// 从 bridge.js startConsoleServer 的内联 if 链搬出（2026-12-15 第九刀）。行为逐字保持。
//
// 三条都在管理端白名单内（agent token 默认拒绝），POST 还会被 CSRF 中间件强制
// application/json + 本机 Origin —— 那两道在 bridge.js 里，不在本模块，别以为搬过来就没有了。
//
// execFile 走注入而不是自己 import：POST /api/butler/run 会真起一个子进程跑
// scripts/butler.mjs（最长 180 秒）。直接 import 的话这个模块没法测，任何一条测试
// 都会真的去巡检一遍。注入之后测试给个假 execFile 就能压住参数拼装与 skipped 透传。
import fs from 'node:fs';
import path from 'node:path';

export const REQUIRED_DEPS = [
  "sendJson",
  "readBody",
  "flushButlerNotification",
  "readJsonSafe",
  "STATE_DIR",
  "ROOT",
  "execFile"
];

/**
 * @param {object} deps 见 REQUIRED_DEPS
 * @returns {(ctx: {req: import('node:http').IncomingMessage, url: URL}) => Promise<boolean>} 命中返回 true
 */
export function createButlerRoutes(deps) {
  const { sendJson, readBody, flushButlerNotification, readJsonSafe, STATE_DIR, ROOT, execFile } = deps;
  return async function handleButler({ req, url }) {
    if (req.method === 'GET' && url.pathname === '/api/butler/latest') {
      void flushButlerNotification(); // 幂等：pending 已发送或 24h 内推过就直接返回
      const latest = readJsonSafe(path.join(STATE_DIR, 'butler', 'latest.json'), null);
      if (!latest) {
        sendJson({ ok: false, error: '管家尚未运行过', hint: 'node scripts/butler.mjs' }, 404);
        return true;
      }
      sendJson({ ok: latest.ok !== false, report: latest });
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/butler/report') {
      try {
        const md = fs.readFileSync(path.join(STATE_DIR, 'butler', 'latest.md'), 'utf8');
        sendJson({ ok: true, markdown: md });
      } catch {
        sendJson({ ok: false, error: '尚未生成报告' }, 404);
      }
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/butler/run') {
      const body = await readBody();
      const args = ['scripts/butler.mjs', '--json', '--trigger', 'manual'];
      if (body?.mode === 'auto') args.push('--auto');
      if (body?.dryRun === true) args.push('--dry-run');
      const exec = await new Promise((resolve) => {
        execFile(process.execPath, args, {
          timeout: 180_000, windowsHide: true, cwd: ROOT, maxBuffer: 8 * 1024 * 1024,
        }, (err, stdout, stderr) => {
          // 管家并发互斥：已有巡检在跑时 butler 会输出 {skipped:true} 而不是覆盖报告。
          // 这里把它透传给控制台，免得按钮显示「已完成」却拿的是上一次的结果。
          let skipped = false;
          try { skipped = !!JSON.parse(String(stdout || '').trim()).skipped; } catch {}
          resolve({
            error: err ? String(err?.message ?? err).slice(0, 200) : null,
            parsed: !!(stdout && String(stdout).trim().startsWith('{')),
            skipped,
            stderr: String(stderr || '').slice(0, 300),
          });
        });
      });
      const latest = readJsonSafe(path.join(STATE_DIR, 'butler', 'latest.json'), null);
      void flushButlerNotification();
      sendJson({ ok: !exec.error && !!latest, report: latest, exec, skipped: !!exec.skipped });
      return true;
    }
    return false;
  };
}
