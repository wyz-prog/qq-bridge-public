#!/usr/bin/env node
/**
 * 浏览器抽帧（WorkBuddy 侧能力，不需要 ffmpeg）
 *
 * 原理：Edge/Chrome 原生就能解码视频。起一个本地 http 服务把视频喂给一个
 * 内嵌页面，页面用 <video> seek + <canvas> drawImage 截帧，POST 回服务端存盘。
 * 全程同源（同 host:port），canvas 不会被污染。
 *
 * 用法：
 *   node scripts/video-frames-browser.mjs --video "D:/path/to/a.mp4" [--count 8] [--out D:/qq-bridge/tmp/vframes] [--no-open]
 *
 * 依赖：本机 Edge AI 浏览器已开（CDP 9222），以及 browser-cdp 技能的 cdp.py
 *       （仅用于把页面打开，抽帧本身完全在页面里做）。--no-open 时只打印 URL 自行打开。
 *
 * 输出：把抽出的帧存为 PNG，打印每帧绝对路径（供后续 ViewImage / 视觉分析）。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

function parseArgs(argv) {
  const a = { count: 8, out: '', video: '', open: true, cdpDir: '/home/user/.workbuddy/skills/browser-cdp/scripts' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--video') a.video = argv[++i];
    else if (k === '--count') a.count = parseInt(argv[++i], 10) || 8;
    else if (k === '--out') a.out = argv[++i];
    else if (k === '--no-open') a.open = false;
    else if (k === '--cdp-dir') a.cdpDir = argv[++i];
  }
  return a;
}

const MIME = {
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v', '.avi': 'video/x-msvideo', '.mkv': 'video/x-matroska',
};

function pageHtml(count) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>video-frames</title>
<style>body{margin:0;background:#111;color:#eee;font:13px system-ui}video{max-width:100%}#log{padding:8px;white-space:pre-wrap}</style>
</head><body>
<video id="v" crossorigin="anonymous" muted playsinline preload="auto"></video>
<div id="log">starting...</div>
<script>
const COUNT = ${count};
const v = document.getElementById('v');
const log = document.getElementById('log');
v.src = '/video';
function say(s){ log.textContent = s; }

async function post(url, body){
  const r = await fetch(url, { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(body) });
  if(!r.ok) throw new Error('POST '+url+' -> '+r.status);
  return r.json().catch(()=>({}));
}
function waitEvent(el, ev, timeoutMs){
  return new Promise((res, rej)=>{
    const t = setTimeout(()=>rej(new Error('timeout '+ev)), timeoutMs);
    el.addEventListener(ev, ()=>{ clearTimeout(t); res(); }, { once:true });
  });
}
// 轮询式 seek：不依赖一次性 seeked 事件（后台标签节流/事件竞态都会漏）。
async function seekTo(el, target, timeoutMs){
  el.currentTime = target;
  const deadline = Date.now() + timeoutMs;
  // 给 seek 一个启动窗口
  for(let k=0;k<3;k++){ await new Promise(r=>setTimeout(r,60)); if(el.seeking) break; }
  while(Date.now() < deadline){
    if(!el.seeking && Math.abs(el.currentTime - target) < 0.35 && el.readyState >= 2) return;
    await new Promise(r=>setTimeout(r,120));
  }
  // 超时但位置已接近也放行
  if(Math.abs(el.currentTime - target) < 0.6 && el.readyState >= 2) return;
  throw new Error('seek timeout @'+target+' (cur='+el.currentTime.toFixed(2)+', seeking='+el.seeking+', rs='+el.readyState+')');
}

window.__vfb = { stage:'init', errors:[] };
window.addEventListener('error', e=>{ window.__vfb.errors.push(String(e.message||e)); });

(async ()=>{
  try {
    window.__vfb.stage = 'wait-metadata';
    await waitEvent(v, 'loadedmetadata', 20000);
    window.__vfb.stage = 'metadata-ok';
    const dur = v.duration;
    if(!isFinite(dur) || dur<=0) throw new Error('duration unknown: '+dur);
    const w = v.videoWidth, h = v.videoHeight;
    if(!w||!h) throw new Error('video size 0');
    // 暂停态逐点 seek：暂停下 set currentTime 会解码出该帧并触发 seeked，最稳。
    try { v.pause(); } catch {}
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    const n = Math.max(1, Math.min(COUNT, 16));
    window.__vfb.stage = 'capturing';
    for(let i=0;i<n;i++){
      const t = dur * (i + 0.5) / n;
      say('frame '+(i+1)+'/'+n+' @ '+t.toFixed(2)+'s');
      await seekTo(v, Math.max(0, Math.min(t, dur-0.05)), 25000);
      // 不用 requestAnimationFrame（后台标签会被节流），用 setTimeout 等解码落帧
      await new Promise(r=>setTimeout(r, 120));
      ctx.drawImage(v, 0, 0, w, h);
      const data = canvas.toDataURL('image/png');
      await post('/frame', { index: i, data, width: w, height: h });
      window.__vfb.stage = 'frame-'+i+'-done';
    }
    await post('/done', { duration: dur, width: w, height: h, frames: n });
    window.__vfb.stage = 'done';
    say('DONE '+n+' frames');
    document.title = 'DONE';
  } catch(e){
    window.__vfb.errors.push(String(e && e.message || e));
    window.__vfb.stage = 'error';
    say('ERROR '+e.message);
    await post('/error', { message: String(e && e.message || e) }).catch(()=>{});
  }
})();
</script></body></html>`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.video || !fs.existsSync(args.video)) {
    console.error('用法: node scripts/video-frames-browser.mjs --video <绝对路径> [--count 8] [--out <目录>]');
    process.exit(2);
  }
  const videoPath = path.resolve(args.video);
  const outDir = args.out ? path.resolve(args.out) : fs.mkdtempSync(path.join(os.tmpdir(), 'vfb-'));
  fs.mkdirSync(outDir, { recursive: true });
  const ext = path.extname(videoPath).toLowerCase();
  const mime = MIME[ext] || 'application/octet-stream';
  const size = fs.statSync(videoPath).size;

  let resolveDone, rejectDone;
  const done = new Promise((res, rej) => { resolveDone = res; rejectDone = rej; });
  const saved = [];
  let pageUrl = '';

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && u.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(pageHtml(args.count));
      return;
    }
    if (req.method === 'GET' && u.pathname === '/video') {
      // 支持 Range（浏览器 seek 必需）
      const range = req.headers.range;
      if (range) {
        const m = /bytes=(\d+)-(\d*)/.exec(range);
        const start = m ? parseInt(m[1], 10) : 0;
        const end = m && m[2] ? parseInt(m[2], 10) : size - 1;
        res.writeHead(206, {
          'content-type': mime,
          'accept-ranges': 'bytes',
          'content-range': `bytes ${start}-${end}/${size}`,
          'content-length': end - start + 1,
        });
        fs.createReadStream(videoPath, { start, end }).pipe(res);
      } else {
        res.writeHead(200, { 'content-type': mime, 'accept-ranges': 'bytes', 'content-length': size });
        fs.createReadStream(videoPath).pipe(res);
      }
      return;
    }
    if (req.method === 'POST' && u.pathname === '/frame') {
      let buf = '';
      req.on('data', (c) => { buf += c; });
      req.on('end', () => {
        try {
          const { index, data } = JSON.parse(buf);
          const b64 = String(data).replace(/^data:image\/\w+;base64,/, '');
          const file = path.join(outDir, `frame_${String(index).padStart(2, '0')}.png`);
          fs.writeFileSync(file, Buffer.from(b64, 'base64'));
          saved.push(file);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        } catch (e) {
          res.writeHead(500); res.end(String(e));
        }
      });
      return;
    }
    if (req.method === 'POST' && u.pathname === '/done') {
      let buf = '';
      req.on('data', (c) => { buf += c; });
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}');
        let info = {};
        try { info = JSON.parse(buf); } catch {}
        resolveDone(info);
      });
      return;
    }
    if (req.method === 'POST' && u.pathname === '/error') {
      let buf = '';
      req.on('data', (c) => { buf += c; });
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}');
        let msg = 'page error';
        try { msg = JSON.parse(buf).message || msg; } catch {}
        rejectDone(new Error(msg));
      });
      return;
    }
    if (u.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    res.writeHead(404); res.end('not found');
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  pageUrl = `http://127.0.0.1:${port}/`;
  console.log('[video-frames-browser] serving at ' + pageUrl + ' (video=' + videoPath + ', bytes=' + size + ')');

  // 尝试用 browser-cdp 的 cdp.py 打开页面（Edge AI 已开时可用）
  if (args.open) {
    const cdpPy = path.join(args.cdpDir, 'cdp.py');
    if (fs.existsSync(cdpPy)) {
      // python 可能不在 Node 子进程的 PATH（Git Bash 的 python 是 shell shim），多路径兜底
      const pyCandidates = ['python', 'python3', 'py',
        '/home/user/.workbuddy/binaries/python/versions/3.13.12/python.exe'];
      let found = false;
      for (const py of pyCandidates) {
        // 注意：cdp.py open 偶发因 websocket 超时返回非零，但其实标签已导航成功。
        // 所以不看退出码判断"打开与否"，只看能否 spawn（ENOENT 才算没 python）。
        const r = spawnSync(py, ['cdp.py', 'open', pageUrl], { cwd: args.cdpDir, encoding: 'utf8', timeout: 20000 });
        if (r.error && r.error.code === 'ENOENT') continue; // 这个 python 不存在，下一个
        found = true;
        // 关键：开完立刻把窗口拉回可见。隐藏/最小化时 Chromium 挂起渲染，<video> 抽帧会永久卡住。
        spawnSync(py, ['cdp.py', 'restore'], { cwd: args.cdpDir, encoding: 'utf8', timeout: 15000 });
        break;
      }
      if (found) {
        console.log('[video-frames-browser] 已尝试打开页面并还原窗口（修复 hidden），等待抽帧回传...（若页面没出来，手动打开 ' + pageUrl + '）');
      } else {
        console.log('[video-frames-browser] 未找到 python，无法自动打开。请手动在 Edge AI 打开：' + pageUrl
          + '\n  并务必保持该标签在前台/窗口不最小化（隐藏会挂起解码）——或手动跑一次 cdp.py restore。');
      }
    } else {
      console.log('[video-frames-browser] 未找到 cdp.py，请手动在 Edge AI 打开：' + pageUrl + '（保持窗口可见）');
    }
  } else {
    console.log('[video-frames-browser] 请手动在 Edge AI 打开：' + pageUrl);
  }

  const timeoutMs = 180000;
  const timer = setTimeout(() => rejectDone(new Error('超时：页面未在 ' + timeoutMs + 'ms 内回传帧（确认 Edge AI 已打开且页面成功加载视频）')), timeoutMs);
  try {
    const info = await done;
    clearTimeout(timer);
    console.log('[video-frames-browser] DONE ' + saved.length + ' frames, duration=' + (info.duration ?? '?') + 's, size=' + (info.width ?? '?') + 'x' + (info.height ?? '?'));
    console.log('[video-frames-browser] outDir=' + outDir);
    for (const f of saved.sort()) console.log(f);
    await new Promise((r) => server.close(r));
    process.exit(0);
  } catch (e) {
    clearTimeout(timer);
    console.error('[video-frames-browser] FAILED: ' + (e && e.message || e));
    await new Promise((r) => server.close(r));
    process.exit(1);
  }
}

main();
