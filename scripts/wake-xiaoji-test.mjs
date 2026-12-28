import fs from 'node:fs';
import { NodeApiClient } from '../src/dsh/dsh-client.js';

const cfg = JSON.parse(fs.readFileSync('D:/qq-bridge/config.json', 'utf8'));
const dsh = cfg.dsh ?? {};
const api = new NodeApiClient(dsh.baseUrl, undefined, {
  token: dsh.authToken,
  tokenExplicit: dsh.authTokenExplicit === true,
  header: dsh.authHeader,
  prefix: dsh.authPrefix,
  allowRemote: dsh.allowRemote === true,
});

const sessionId = 'session-0bec137e-7525-47a1-8e67-97bc8f6ea2a1';
const text = process.argv.slice(2).join(' ').trim();
if (!text) {
  console.error('用法: node wake-xiaoji-test.mjs "要对小吉说的话"');
  process.exit(1);
}
const accepted = await api.sessions.prompt({ sessionId, mode: 'queue', content: [{ type: 'text', text }] });
console.log(JSON.stringify(accepted));
