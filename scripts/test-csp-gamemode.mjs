// 判据：console.html 的 CSP 必须放行到 3210 的 connect-src，否则游戏模式按钮被浏览器拦
import { bridgeSource } from './lib/bridge-source.mjs';
const src = bridgeSource();
const m = src.match(/'Content-Security-Policy':\s*"([^"]+)"/);
if (!m) { console.error('FAIL: 找不到 CSP 定义'); process.exit(1); }
const csp = m[1];
const cm = csp.match(/connect-src([^;]*)/);
if (!cm) { console.error('FAIL: CSP 无 connect-src → 浏览器禁止 fetch 到 3210，游戏模式按钮必显示「服务未启动」'); process.exit(1); }
if (!cm[1].includes('127.0.0.1:3210')) { console.error('FAIL: connect-src 未放行 127.0.0.1:3210'); process.exit(1); }
if (/connect-src[^;]*\*/.test(csp)) { console.error('FAIL: connect-src 用了 * 过度放宽'); process.exit(1); }
console.log('PASS: CSP connect-src 精确放行 127.0.0.1:3210');
