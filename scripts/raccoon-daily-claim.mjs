#!/usr/bin/env node
// 小浣熊每日积分领取（接口方式，不占窗口）
// 用法: node scripts/raccoon-daily-claim.mjs [--account "RaccoonJoseph (6591)"] [--all] [--apply]
// 默认 dry-run：只 prepare 看是否要验证码，不提交 claim
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'yaml';

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };

const stateFile = path.join(os.homedir(), '.dsh', 'channel-pack', 'state.json');
const credFile = path.join(os.homedir(), '.dsh', '.credentials.yaml');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) RaccoonWork/1.3.2 Chrome/131.0.0.0 Electron/31.0.0 Safari/537.36';
const H = (token) => ({
  'authorization': `Bearer ${token}`,
  'user-agent': UA,
  'accept': 'application/json, text/plain, */*',
  'content-type': 'application/json',
  'origin': 'https://xiaohuanxiong.com',
  'referer': 'https://xiaohuanxiong.com/',
  'accept-language': 'zh-CN,zh;q=0.9',
});

async function api(token, method, url, body) {
  const r = await fetch(url, { method, headers: H(token), body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  let j = null; try { j = JSON.parse(t); } catch {}
  return { status: r.status, json: j, text: t };
}

const accounts = (JSON.parse(fs.readFileSync(stateFile, 'utf8'))?.accounts || [])
  .filter(a => (a.provider || a.platform || '') === 'raccoon');
const refs = yaml.parse(fs.readFileSync(credFile, 'utf8'))?.refs || {};

function tokenOf(a) {
  const ref = a.credentialRef || a.credential?.ref || a.ref;
  try { return JSON.parse(refs[ref] || '{}')?.access_token || ''; } catch { return ''; }
}

const wanted = val('--account');
const targets = has('--all') ? accounts : accounts.filter(a => wanted && (a.nickname || '') === wanted);
if (!targets.length) { console.error('未匹配到账号。可用:', accounts.map(a => a.nickname).join(' / ')); process.exit(2); }

const apply = has('--apply');
for (const a of targets) {
  const name = a.nickname || '?';
  const token = tokenOf(a);
  if (!token) { console.log(`${name}: 无 token，跳过`); continue; }

  const st = await api(token, 'GET', 'https://xiaohuanxiong.com/api/web/office/v3/setting_info');
  const claim = st.json?.data?.daily_point_claim || {};
  const bal = await api(token, 'GET', 'https://xiaohuanxiong.com/api/web/points/v1/balance');
  const before = bal.json?.data?.available_points ?? '?';
  console.log(`\n${name}  status=${claim.status}  可领=${claim.points ?? '?'}  余额=${before}`);

  if (claim.status === 'claimed') { console.log('  今日已领，跳过'); continue; }
  if (claim.status !== 'claimable') { console.log('  非领取窗口（status 不是 claimable），跳过'); continue; }

  const pre = await api(token, 'POST', 'https://xiaohuanxiong.com/api/web/points/v2/daily-claim/prepare', {});
  const ct = pre.json?.data?.claim_token;
  const needsCaptcha = JSON.stringify(pre.json || {}).match(/captcha|verify|certify/i);
  console.log(`  prepare: HTTP ${pre.status} claim_token=${ct ? '拿到' : '无'} ${needsCaptcha ? '响应含验证字段' : '响应无验证要求'}`);
  if (!ct) { console.log('  prepare 未给 token，停止:', pre.text.slice(0, 200)); continue; }

  if (!apply) { console.log('  [dry-run] 不提交 claim。加 --apply 才会真领'); continue; }

  const cl = await api(token, 'POST', 'https://xiaohuanxiong.com/api/web/points/v2/daily-claim', { claim_token: ct });
  console.log(`  claim: HTTP ${cl.status}  ${cl.text.slice(0, 240)}`);
  const after = await api(token, 'GET', 'https://xiaohuanxiong.com/api/web/points/v1/balance');
  console.log(`  领取后余额: ${after.json?.data?.available_points ?? '?'}（原 ${before}）`);
}