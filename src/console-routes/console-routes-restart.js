// 重启桥接：POST /api/restart（2026-12-15 第四刀从 startConsoleServer 整段搬出，逻辑零改动）
//
// 只有 40 行，却是「能让进程自己退出」的高危入口，留在 3000 行大函数里每次查因都得滚半天。
// 测试绝不能真的调成功路径（150ms 后 process.exit(0)），所以审计拼装抽成 buildRestartAudit 单独断言。
import fs from 'node:fs';
import path from 'node:path';

/**
 * 重启审计对象（2026-11-16：重启请求必须说清「谁、为什么」）。
 *
 * 起因：守护日志连拉 6 次 bridge、却没有一条对应退出记录，事后分不清是哪个会话在反复重启。
 * 2026-11-24 补 remotePort：source=unknown 时唯一能回溯的线索就是「谁连进来的」，
 * 事后用 netstat -ano 能反查到 PID，不必再靠时间点猜。
 */
export function buildRestartAudit(req) {
  return {
    at: Date.now(),
    ip: String(req.socket?.remoteAddress || ''),
    port: Number(req.socket?.remotePort) || 0,
    source: String(req.headers['x-restart-source'] || 'unknown').slice(0, 60),
    // 头只允许 ByteString，调用方会 URL 编码中文原因；这里解回来便于人看。
    reason: (() => {
      const raw = String(req.headers['x-restart-reason'] || '').slice(0, 240);
      try { return decodeURIComponent(raw).slice(0, 160); } catch { return raw.slice(0, 160); }
    })(),
    // 同 agent 多窗口时用 session 区分是谁按的重启；同样走 URL 编码规避 ByteString 限制。
    session: (() => {
      const raw = String(req.headers['x-restart-session'] || '').slice(0, 240);
      if (!raw) return '';
      try { return decodeURIComponent(raw).slice(0, 40); } catch { return raw.slice(0, 40); }
    })(),
    ua: String(req.headers['user-agent'] || '').slice(0, 120),
  };
}

export function createRestartRoute(deps) {
  const {
    sendJson, log, stateDir, saveState, saveSocialV2State, disposeAllSync, releaseLock,
  } = deps;

  return async ({ req, url }) => {
    if (req.method !== 'POST' || url.pathname !== '/api/restart') return false;

    const audit = buildRestartAudit(req);
    try {
      fs.appendFileSync(path.join(stateDir, 'restart-audit.jsonl'), `${JSON.stringify(audit)}\n`, 'utf8');
    } catch { /* 审计写不进去不能挡住重启本身 */ }
    log(
      `[restart] 收到重启请求 source=${audit.source}${audit.session ? ` session=${audit.session}` : ''}`
        + ` reason=${audit.reason || '-'} ip=${audit.ip || '-'} port=${audit.port || '-'}`
        + (audit.source === 'unknown' ? '  ⚠️ 无来源头：请让调用方带 x-restart-source，否则无法归因' : ''),
    );
    sendJson({ ok: true, message: '正在重启桥接（若由守护窗口启动，5 秒后自动恢复）…' });
    setTimeout(() => {
      log('控制台：重启桥接');
      // 退出前落盘：SIGINT/SIGTERM 的收尾路径会 saveState()/saveSocialV2State()，
      // 而重启这条路径以前直接 process.exit，500ms 窗口内改动的唤醒配置/计数器会丢。
      try { saveState(); } catch (error) { log('重启前保存会话映射失败:', error?.message ?? error); }
      try { saveSocialV2State(); } catch (error) { log('重启前保存二代会话状态失败:', error?.message ?? error); }
      try {
        const r = disposeAllSync();
        if (r.errors.length) log('重启前清理有错误:', JSON.stringify(r.errors));
      } catch (error) { log('重启前清理异常:', error?.message ?? error); }
      releaseLock();
      process.exit(0);
      // 2026-11-24：150ms 足够让 127.0.0.1 上的响应送到调用方（以前 500ms，纯白等）。
      // 端口空窗每一毫秒都会延长 MCP 撞上 fetch failed 的窗口。
    }, 150);
    return true;
  };
}