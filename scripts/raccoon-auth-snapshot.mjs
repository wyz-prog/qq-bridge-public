import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import yaml from 'yaml';

const AUTH = '/home/user\\.office-raccoon\\agent\\config\\auth.json';
const STORE = '/srv/\RaccoonWork-profiles\\auth';
const stateFile = path.join(os.homedir(), '.dsh', 'channel-pack', 'state.json');
const credFile = path.join(os.homedir(), '.dsh', '.credentials.yaml');

fs.mkdirSync(STORE, { recursive: true });
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);

const accounts = (JSON.parse(fs.readFileSync(stateFile, 'utf8'))?.accounts || [])
  .filter(a => (a.provider || a.platform || '') === 'raccoon');
const refs = yaml.parse(fs.readFileSync(credFile, 'utf8'))?.refs || {};

async function who(token) {
  const r = await fetch('https://xiaohuanxiong.com/api/web/office/v3/setting_info', {
    headers: {
      'authorization': `Bearer ${token}`,
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'accept': 'application/json',
    },
  });
  const j = await r.json().catch(() => null);
  const d = j?.data || {};
  return {
    status: r.status,
    nick: d?.user?.nickname || d?.user?.name || d?.nickname || '?',
    phone: String(d?.user?.mobile || d?.user?.phone || '').replace(/(\d{3})\d{4}(\d{4})/, '$1****$2'),
    claim: d?.daily_point_claim?.status || '?',
  };
}

console.log('账号池字段示例:', Object.keys(accounts[0] || {}).join(', '));

for (const a of accounts) {
  const ref = a.credential?.ref || a.credentialRef || a.ref;
  const name = a.label || a.name || a.account || a.nickname || '';
  let token = '';
  try { token = JSON.parse(refs[ref] || '{}')?.access_token || ''; } catch {}
  if (!token) { console.log(`跳过 ${name}: 无 token`); continue; }
  const w = await who(token);
  console.log(`${name}: ${w.nick} ${w.phone} claim=${w.claim} fp=${sha(token)}`);
  if (name && /Raccoon/i.test(name)) {
    const f = path.join(STORE, `${name}.json`);
    fs.writeFileSync(f, JSON.stringify({ access_token: token, office_identity: 'personal' }, null, 2) + '\n');
    console.log(`   已写入快照: ${f}`);
  }
}

const cur = JSON.parse(fs.readFileSync(AUTH, 'utf8'));
const live = path.join(STORE, `_live-${new Date().toISOString().slice(0, 10)}.json`);
fs.writeFileSync(live, JSON.stringify(cur, null, 2) + '\n');
console.log(`\n当前正在使用的 auth.json 已备份: ${live}  (fp=${sha(cur.access_token)})`);
console.log('\n快照目录内容:');
for (const f of fs.readdirSync(STORE)) console.log('  ' + f);