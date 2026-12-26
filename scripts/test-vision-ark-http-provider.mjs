// 判据：vision-router 必须配有火山方舟豆包视觉 httpProviders 兜底后端，
// 且不能破坏现有「免费云优先」结构。配置缺失/写错即 FAIL。
import fs from 'fs';

const PATCH = '/home/user/.dsh/profiles/desktop/cordis.patch.yml';
const text = fs.readFileSync(PATCH, 'utf8');

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (detail ? ' | ' + detail : '')); }
}

// 定位 vision-router 的 config 块（从 - id: vision-router 到下一个 - id:/- insert:）
const start = text.indexOf('- id: vision-router');
check('vision-router 块存在', start >= 0);
const tail = text.slice(start + 1);
const next = tail.search(/\n\s*- (id|insert):/);
const block = next >= 0 ? tail.slice(0, next) : tail;

// httpProviders 段
check('config 内有 httpProviders 段', /httpProviders\s*:/.test(block));
check('baseURL 指向火山方舟 OpenAI 兼容端点',
  /baseURL\s*:\s*https:\/\/ark\.cn-beijing\.volces\.com\/api\/v3/.test(block));
check('model 是已开通且实测能看图的豆包视觉档（2-1-lite）',
  /model\s*:\s*["']?doubao-seed-2-1-lite/.test(block));
check('model 不是未开通的 pro 档',
  !/model\s*:\s*["']?doubao-seed-2-1-pro/.test(block));
check('apiKeyEnv 指向 VOLC_ARK_API_KEY',
  /apiKeyEnv\s*:\s*["']?VOLC_ARK_API_KEY/.test(block));
check('免费云优先未被破坏（freeCloudFirst 仍为 true）',
  /freeCloudFirst\s*:\s*true/.test(block));
check('免费兜底未被破坏（freeFallback 仍为 true）',
  /freeFallback\s*:\s*true/.test(block));

console.log(`\n结果: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
