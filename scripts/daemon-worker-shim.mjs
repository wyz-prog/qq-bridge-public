// daemon-worker-shim.mjs —— 把一个现有守护脚本当 worker 线程跑
// 原则：守护脚本本身一行不改。宿主通过 workerData 告诉这里「用哪个脚本、带什么参数」，
// 这里把 process.argv 摆成脚本期望的样子再 import。
// 已知取舍：worker 里 process.chdir 是进程级的，所以 cwd 由宿主统一设成 /srv/qq-bridge，
// 各守护内部用的都是 ROOT/绝对路径，不依赖 cwd。
import { workerData } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const { name, script, args = [], logDir } = workerData;

process.argv = [process.execPath, script, ...args];

// worker 的 console 会串进宿主 stdout；这些守护本来各写各的 state/*.log，
// 所以把宿主侧的 console 收进 logs/daemon-<name>.log，避免噪音，也方便单独看。
try {
  fs.mkdirSync(logDir, { recursive: true });
  const logPath = path.join(logDir, `daemon-${name}.log`);
  const fmt = (p) => {
    if (typeof p === 'string') return p;
    try { return JSON.stringify(p); } catch { return String(p); }
  };
  const write = (lvl, parts) => {
    try {
      fs.appendFileSync(logPath, `[${new Date().toISOString()}] [${lvl}] ${parts.map(fmt).join(' ')}\n`, 'utf8');
    } catch {}
  };
  console.log = (...a) => write('info', a);
  console.info = (...a) => write('info', a);
  console.warn = (...a) => write('warn', a);
  console.error = (...a) => write('error', a);
} catch {}

try {
  await import(pathToFileURL(script).href);
} catch (e) {
  console.error('导入失败：' + (e && e.stack ? e.stack : e));
  process.exit(1);
}
