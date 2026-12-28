#!/usr/bin/env node
// 商汤小浣熊一键加号：本地起「手机号+短信验证码」登录页（带阿里云滑块）→ 登录拿 JWT → 写凭证 + 入账号池。
//
// 背景：小浣熊走 DSH 的 channel-pack（dsh-our-free-model），凭证是 JWT 对存在
//   ~/.dsh/.credentials.yaml（RACCOON_ACCOUNT_*），账号元数据在 ~/.dsh/channel-pack/state.json。
//   DSH 插件的 account.create 是内部 IPC、外部调不到；本脚本复刻其短信登录 HTTP 流程
//   （接口/字段/加密/滑块 SceneId 全部与 pack.js 一致），自己落凭证和入池。
//   凭证 never 打印，只回脱敏手机号。
//
// 用法：
//   node scripts/raccoon-add-account.mjs            # 起本地登录页（默认 8791）
//   node scripts/raccoon-add-account.mjs --port 8791 # 指定端口
//   node scripts/raccoon-add-account.mjs --dry-run   # 只登录拿 JWT，不写文件（验证用）
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';

const API_BASE = 'https://xiaohuanxiong.com';
const AUTH_PREFIX = '/api/web/auth/v1';
const CIPHER_KEY = Buffer.from('senseraccoon2023', 'utf8'); // pack.js: RACCOON_PHONE_CIPHER_SECRET
const CAPTCHA = { sceneId: '1pkmy0x3', prefix: 'hk1r5l' };   // pack.js: product.aliyunCaptcha
const CRED_FILE = path.join(os.homedir(), '.dsh', '.credentials.yaml');
const STATE_FILE = path.join(os.homedir(), '.dsh', 'channel-pack', 'state.json');
const UA = 'Raccoon Work/1.0.35 (Windows)';

const DRY = process.argv.includes('--dry-run');
const portArg = process.argv.indexOf('--port');
const PORT = portArg >= 0 ? Number(process.argv[portArg + 1]) : 8791;

function shortId() { return crypto.randomBytes(4).toString('hex'); }
function maskPhone(s) { const d = String(s || '').replace(/\D/g, ''); return d.length >= 7 ? d.slice(0, 3) + '****' + d.slice(-4) : d; }
function decodeJwtExpMs(token) {
  try {
    const p = token.split('.');
    const payload = JSON.parse(Buffer.from(p[1] || '', 'base64url').toString('utf8'));
    return typeof payload.exp === 'number' && payload.exp > 0 ? payload.exp * 1000 : undefined;
  } catch { return undefined; }
}
function encryptPhone(phone) {
  const nonce = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-128-cfb', CIPHER_KEY, nonce);
  cipher.setAutoPadding(false);
  const ct = Buffer.concat([cipher.update(Buffer.from(phone, 'utf8')), cipher.final()]);
  return Buffer.concat([nonce, ct]).toString('base64');
}
async function api(apiPath, body) {
  const r = await fetch(API_BASE + AUTH_PREFIX + apiPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25000),
  });
  return r.json();
}
async function sendSms(phone, captchaParam) {
  const j = await api('/send_sms', { captcha_param: captchaParam || '', nation_code: '86', phone: encryptPhone(phone) });
  if (j?.code !== 0) throw new Error(j?.message || j?.msg || '短信发送失败(code=' + j?.code + ')');
  return true;
}
async function loginWithSms(phone, smsCode) {
  const j = await api('/login_with_sms', { nation_code: '86', phone: encryptPhone(phone), sms_code: smsCode });
  if (j?.code !== 0) throw new Error(j?.message || j?.msg || '短信登录失败(code=' + j?.code + ')');
  const d = j.data || {};
  if (!d.access_token) throw new Error('登录响应缺少 access_token');
  const exp = decodeJwtExpMs(d.access_token);
  return {
    credential: {
      access_token: d.access_token,
      refresh_token: d.refresh_token || '',
      ...(exp ? { expires_at: String(exp) } : {}),
    },
    user: { phone },
  };
}

function writeCredential(credential) {
  const ref = 'RACCOON_ACCOUNT_' + shortId().toUpperCase();
  const txt = fs.readFileSync(CRED_FILE, 'utf8');
  const eol = txt.includes('\r\n') ? '\r\n' : '\n';
  const lines = txt.split(/\r?\n/);
  let last = -1;
  lines.forEach((l, i) => { if (/^\s*RACCOON_ACCOUNT_/.test(l)) last = i; });
  const value = JSON.stringify(credential).replace(/'/g, "''");
  lines.splice(last + 1, 0, `  ${ref}: '${value}'`);
  fs.copyFileSync(CRED_FILE, CRED_FILE + '.bak-add-' + Date.now());
  fs.writeFileSync(CRED_FILE, lines.join(eol), 'utf8');
  return ref;
}
function addToPool(ref, credential, user) {
  const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  const id = 'raccoon-' + shortId();
  const phone = String(user.phone || '');
  const tail = phone.length >= 4 ? phone.slice(-4) : shortId().slice(0, 4);
  const nickname = `Raccoon ${tail}`;
  const expires = decodeJwtExpMs(credential.access_token);
  state.accounts = state.accounts || [];
  state.accounts.push({
    id, provider: 'raccoon', nickname, enabled: true,
    credentialRef: ref, refreshable: !!credential.refresh_token,
    createdAt: Date.now(), ...(expires ? { expiresAt: expires } : {}),
  });
  fs.copyFileSync(STATE_FILE, STATE_FILE + '.bak-add-' + Date.now());
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n', 'utf8');
  return { id, nickname, tail };
}

const PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>小浣熊加号 · 短信登录</title>
<style>body{font-family:system-ui,"Microsoft YaHei",sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f5f6f8;color:#1f2329}
.card{background:#fff;border-radius:14px;padding:26px 30px;box-shadow:0 4px 24px rgba(0,0,0,.08);width:380px}
h1{font-size:18px;margin:0 0 4px}.hint{font-size:12px;color:#8a9099;margin:0 0 18px}
label{display:block;font-size:13px;margin:10px 0 6px;color:#4e5969}
input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #dcdfe6;border-radius:8px;font-size:14px;outline:none}
input:focus{border-color:#3370ff}.row{display:flex;gap:8px}
button{background:#3370ff;color:#fff;border:0;border-radius:8px;padding:10px 14px;font-size:14px;cursor:pointer}
button:disabled{background:#c9cdd4;cursor:default}.wide{width:100%;margin-top:14px}
#captcha-element{margin:10px 0}.st{font-size:13px;margin-top:12px;min-height:18px;color:#4e5969}
.st[data-tone=ok]{color:#0f9d58}.st[data-tone=err]{color:#d93026}</style></head>
<body><div class="card">
<h1>商汤小浣熊 · 加号</h1><p class="hint">手机号 + 短信验证码登录，凭证自动入库</p>
<label for="phone">手机号</label>
<div class="row"><input id="phone" type="tel" inputmode="numeric" maxlength="11" placeholder="11 位手机号">
<button id="sendCode" type="button">获取验证码</button></div>
<div id="captcha-element"></div>
<label for="smsCode">验证码</label>
<input id="smsCode" type="text" inputmode="numeric" maxlength="6" placeholder="6 位短信验证码">
<button id="doLogin" class="wide" type="button">登录并入库</button>
<div class="st" id="st"></div>
</div>
<script src="https://o.alicdn.com/captcha-frontend/aliyunCaptcha/AliyunCaptcha.js"></script>
<script>
(function(){
'use strict';
var st=document.getElementById('st'),phone=document.getElementById('phone'),code=document.getElementById('smsCode');
var sendBtn=document.getElementById('sendCode'),loginBtn=document.getElementById('doLogin');
function setSt(t,tone){st.textContent=t;if(tone)st.setAttribute('data-tone',tone);else st.removeAttribute('data-tone');}
function submitSend(p){
  var p_=(phone.value||'').trim();
  if(!/^1[3-9]\\d{9}$/.test(p_)){setSt('请输入有效的 11 位手机号','err');return;}
  sendBtn.disabled=true;setSt('发送中…');
  fetch('/send-sms',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone:p_,captchaParam:p||''})})
  .then(function(r){return r.json()}).then(function(d){
    if(d&&d.ok){setSt('验证码已发送，请查收短信','ok');}
    else{setSt((d&&d.message)||'发送失败，请重试','err');}
  }).catch(function(){setSt('发送失败，请检查网络','err')}).finally(function(){sendBtn.disabled=false;});
}
function boot(){
  if(typeof window.initAliyunCaptcha!=='function'){setTimeout(boot,300);return;}
  window.initAliyunCaptcha({
    SceneId:'${CAPTCHA.sceneId}',prefix:'${CAPTCHA.prefix}',mode:'popup',
    element:'#captcha-element',button:'#sendCode',
    captchaVerifyCallback:function(param){submitSend(param);return{captchaResult:true,bizResult:true};},
    onBizResultCallback:function(){return null;},getInstance:function(){return null;},
    slideStyle:{width:320,height:40},language:'cn'
  });
}
boot();
sendBtn.addEventListener('click',function(){
  if(typeof window.initAliyunCaptcha!=='function'){setSt('验证码组件未加载，检查网络','err');submitSend('');}
});
loginBtn.addEventListener('click',function(){
  var p_=(phone.value||'').trim(),c=(code.value||'').trim();
  if(!/^1[3-9]\\d{9}$/.test(p_)){setSt('请输入有效的手机号','err');return;}
  if(!c){setSt('请输入验证码','err');return;}
  loginBtn.disabled=true;setSt('登录中…');
  fetch('/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({phone:p_,smsCode:c})})
  .then(function(r){return r.json()}).then(function(d){
    if(d&&d.ok){setSt('登录成功，凭证已入库 ✓','ok');}
    else{setSt((d&&d.message)||'登录失败，请重试','err');loginBtn.disabled=false;}
  }).catch(function(){setSt('登录失败，请检查网络','err');loginBtn.disabled=false;});
});
})();
</script></body></html>`;

async function main() {
  let lastPhone = '';
  let settled = false;
  let finishTimer = null;
  const server = http.createServer(async (req, res) => {
    const json = (obj, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
    if (req.url === '/' || req.url?.startsWith('/?')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(PAGE);
      return;
    }
    if (req.url === '/send-sms' && req.method === 'POST') {
      try {
        let body = ''; for await (const c of req) body += c;
        const { phone, captchaParam } = JSON.parse(body || '{}');
        if (!/^1[3-9]\d{9}$/.test(phone || '')) return json({ ok: false, message: '手机号无效' }, 400);
        await sendSms(phone, captchaParam);
        lastPhone = phone;
        return json({ ok: true });
      } catch (e) { return json({ ok: false, message: e.message }, 200); }
    }
    if (req.url === '/login' && req.method === 'POST') {
      try {
        let body = ''; for await (const c of req) body += c;
        const { phone, smsCode } = JSON.parse(body || '{}');
        const p = phone || lastPhone;
        if (!/^1[3-9]\d{9}$/.test(p || '')) return json({ ok: false, message: '手机号无效' }, 400);
        if (!smsCode) return json({ ok: false, message: '验证码为空' }, 400);
        const { credential, user } = await loginWithSms(p, smsCode);
        console.log('短信登录成功:', maskPhone(p));
        if (!DRY) {
          const ref = writeCredential(credential);
          const info = addToPool(ref, credential, { phone: p });
          console.log('凭证写入:', ref, '| 账号入池:', info.id, '|', info.nickname);
          console.log('当前池账号数:', JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')).accounts.length);
        } else {
          console.log('[dry-run] 未写文件。');
        }
        settled = true;
        finishTimer = setTimeout(() => { server.close(); process.exit(0); }, 1500);
        return json({ ok: true });
      } catch (e) { return json({ ok: false, message: e.message }, 200); }
    }
    res.writeHead(404); res.end('Not found');
  });

  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${PORT}/`;
  console.log('=== 小浣熊加号（短信登录）===');
  console.log('登录页已起:', url);
  console.log('（手机号加密 + 滑块参数与 DSH 插件同口径；JWT 全程不打印）');
  try {
    const { execFileSync } = require('node:child_process');
    execFileSync('cmd', ['/c', 'start', '', url], { stdio: 'ignore' });
  } catch {}
  // 10 分钟无人操作自动退出
  setTimeout(() => { if (!settled) { console.log('超时未登录，退出。'); server.close(); process.exit(2); } }, 10 * 60 * 1000).unref();
}

main().catch((e) => { console.error('失败:', e.message); process.exit(1); });
