// 控制台令牌表单页（从 bridge.js 的 startConsoleServer 内联模板搬出，第 57 刀，2026-12-15）。
// 纯静态 HTML + 一小段 localStorage 自愈脚本，零插值：整块搬出字节不变。
// 为什么单独立一个模块：这段占了 startConsoleServer 59 行，是函数里唯一没有闭包依赖的部分。

export const TOKEN_FORM_HTML = `<!doctype html><meta charset="utf-8"><title>需要令牌 · 桥接控制台</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  :root{color-scheme:dark}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
       background:#12151a;color:#e6e9ef;font:14px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
  .card{width:min(440px,90vw);background:#1a1f27;border:1px solid #2a323d;border-radius:12px;
        padding:26px 26px 22px;box-shadow:0 12px 40px rgba(0,0,0,.45)}
  h1{margin:0 0 6px;font-size:17px;font-weight:600}
  p{margin:0 0 14px;color:#8b97a8;font-size:13px}
  label{display:block;margin:0 0 6px;font-size:12px;color:#9aa6b6}
  input{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid #333d4a;
        background:#0f1319;color:#e6e9ef;font-size:13px;font-family:ui-monospace,Consolas,monospace}
  input:focus{outline:none;border-color:#3b82f6;box-shadow:0 0 0 3px rgba(59,130,246,.18)}
  button{margin-top:14px;width:100%;padding:10px;border:0;border-radius:8px;background:#2f6fed;
         color:#fff;font-size:14px;font-weight:600;cursor:pointer}
  button:hover{background:#3b7bf5}
  code{background:#0f1319;border:1px solid #2a323d;border-radius:4px;padding:1px 5px;font-size:12px}
  .tip{margin:14px 0 0;font-size:12px;color:#6b7686;line-height:1.7}
</style>
<div class=card>
  <h1>桥接控制台</h1>
  <p id=hint>正在用浏览器里已保存的令牌恢复…</p>
  <form id=f hidden>
    <label for=t>控制台访问令牌</label>
    <input id=t type=password autocomplete=off autofocus placeholder="粘贴下方文件里的整行内容">
    <button type=submit>进入控制台</button>
  </form>
  <p class=tip>令牌文件：<code>/srv/\qq-bridge\\state\\console-token</code>（整行复制，含字符即可）。<br>
  进过一次后令牌会存在浏览器本地，刷新不再需要重贴。</p>
</div>
<script>
(function () {
  var K = 'consoleToken', TRY = 'consoleTokenReplay';
  var saved = null;
  try { saved = localStorage.getItem(K); } catch (e) {}
  var tried = 0;
  try { tried = Number(sessionStorage.getItem(TRY) || 0); } catch (e) {}
  // 旧令牌只重放一次：重放回来还是 401，说明它已失效（被轮换/换过库），
  // 再放就是死循环，所以清掉它、摆表单。
  if (saved && tried < 1) {
    try { sessionStorage.setItem(TRY, '1'); } catch (e) {}
    location.replace('/?token=' + encodeURIComponent(saved));
    return;
  }
  try { sessionStorage.removeItem(TRY); } catch (e) {}
  if (saved) { try { localStorage.removeItem(K); } catch (e) {} }
  document.getElementById('hint').hidden = true;
  var f = document.getElementById('f');
  f.hidden = false;
  f.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var v = (document.getElementById('t').value || '').trim();
    if (!v) return;
    try { localStorage.setItem(K, v); } catch (e) {}
    location.replace('/?token=' + encodeURIComponent(v));
  });
})();
</script>`;
