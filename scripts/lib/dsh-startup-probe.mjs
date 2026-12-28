/**
 * DSH 启动探测工具（2026-12-27 从 scripts/dsh-guard.mjs 拆出，逻辑逐字不变）。
 *
 * 为什么单独一个文件：dsh-guard.mjs 正好顶到 file-cap 的 1150 硬线，
 * 以后再加一行就会被 pre-commit 拒。这 4 个函数只读日志文件、只连本机端口，
 * 跟「守护该不该拉起」的判断无关，搬出来最不伤行为。
 *
 * 依赖只有 fs 和 execFileSync；路径全部从参数进来，不再读全局常量，
 * 这样测试里能直接塞临时目录。
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

/** 取 desktop.log 当前字节数 —— 拉起瞬间存一份，之后只有「比它更大」的 dsh web 行才算本轮的就绪。 */
export function desktopLogSize(desktopLogPath) {
  try { return fs.statSync(desktopLogPath).size; } catch { return 0; }
}

/**
 * 在 desktop.log 里找「本次拉起之后才写入」的 `dsh web:` 行。
 *
 * 为什么按字节偏移而不是 grep 全文：端口是持久的（多次启动都用 59833），
 * 全文搜索会命中上一轮的历史行，直接把就绪时间判成 0 秒。只有偏移 > baseOffset
 * 的那条才是这一轮 host 真的打印的。
 */
export function findRecentDshWebLine(desktopLogPath, baseOffset) {
  try {
    const st = fs.statSync(desktopLogPath);
    if (st.size <= baseOffset) return null;
    const fd = fs.openSync(desktopLogPath, 'r');
    let text = '';
    try {
      const buf = Buffer.alloc(st.size - baseOffset);
      fs.readSync(fd, buf, 0, buf.length, baseOffset);
      text = buf.toString('utf8');
    } finally { fs.closeSync(fd); }
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const m = line.match(/dsh web: http:\/\/127\.0\.0\.1:(\d{2,5})\//);
      if (m) return { port: Number(m[1]), line: line.trim(), offset: st.size };
    }
  } catch { /* 读不到就算了 */ }
  return null;
}

/**
 * 端口活不活。401 也算活（DSH 的 HTTP 服务对无 token 请求返 401，
 * 说明监听已起、鉴权在工作）；ECONNREFUSED / TIMEOUT 才是真没起来。
 */
export function probePortOnce(port) {
  // port 会直接拼进下面的 -e 脚本串里，先卡死范围，别让它带进非数字字符。
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  try {
    const out = execFileSync(process.execPath, ['-e', `
      const http=require('http');
      const req=http.get({host:'127.0.0.1',port:${port},path:'/',timeout:1200},res=>{
        res.resume(); process.stdout.write(String(res.statusCode)); process.exit(0);
      });
      req.on('timeout',()=>{req.destroy();process.stdout.write('TIMEOUT');process.exit(0)});
      req.on('error',e=>{process.stdout.write('ERR:'+e.code);process.exit(0)});
    `], { encoding: 'utf8', timeout: 4000, windowsHide: true }).trim();
    return /^[23]\d\d$/.test(out) || out === '401' ? out : null;
  } catch { return null; }
}
