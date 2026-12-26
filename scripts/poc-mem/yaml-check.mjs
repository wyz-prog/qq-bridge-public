// 只做一件事：把 DSH 的 profile yml 解析一遍，确认我们的 disabled 插入没破坏结构
// 注意：Windows 上 ESM 的绝对路径必须走 pathToFileURL，直接写 'D:/...' 会报 ERR_UNSUPPORTED_ESM_URL_SCHEME
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const YAML = (await import(pathToFileURL('D:/qq-bridge/node_modules/yaml/dist/index.js').href)).default;
const f = '/home/user/.dsh/profiles/desktop/cordis.patch.yml';
const txt = fs.readFileSync(f, 'utf8');
const doc = YAML.parseDocument(txt);
if (doc.errors && doc.errors.length) {
  console.log('YAML 解析失败：');
  for (const e of doc.errors.slice(0, 5)) console.log('  -', e.message);
  process.exit(1);
}
const d = doc.toJS();
const s = JSON.stringify(d);
const n = (s.match(/"disabled":true/g) || []).length;
console.log('YAML 解析通过 ✔  disabled:true 命中', n, '个');
console.log('顶层键：', Object.keys(d).slice(0, 8).join(', '));
