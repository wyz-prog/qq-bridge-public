// 宿主：用三种形态各跑 5 个"守护"，量各自的常驻成本
import { Worker } from 'node:worker_threads';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const mode = process.argv[2] || 'inproc';
const N = Number(process.argv[3] || 5);
const dir = path.dirname(fileURLToPath(import.meta.url));
const mod = path.join(dir, 'bench-module.mjs');
const keep = [];

if (mode === 'child') {
  for (let i = 0; i < N; i++) {
    keep.push(spawn(process.execPath, [mod, String(i)], { stdio: 'ignore', windowsHide: true }));
  }
} else if (mode === 'worker') {
  for (let i = 0; i < N; i++) keep.push(new Worker(mod, { workerData: i }));
} else {
  const m = await import(pathToFileURL(mod).href);
  for (let i = 0; i < N; i++) m.boot(i);
}

await new Promise((r) => setTimeout(r, 13000));
const s = process.memoryUsage();
console.log(JSON.stringify({ mode, n: N, hostRssMB: +(s.rss / 1048576).toFixed(1), hostHeapMB: +(s.heapUsed / 1048576).toFixed(1) }));
for (const k of keep) { try { k.kill ? k.kill() : k.terminate(); } catch {} }
process.exit(0);
