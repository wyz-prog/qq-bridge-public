// 判据：vision-router.httpProviders 必须把智谱 glm-4v-flash 作为「看图专用档」接入，
// 且不能破坏现有火山方舟豆包 lite 主档 + 免费云优先结构。配置缺失/写错即 FAIL。
// 用法：看图时单独扔给 glm-4v-flash，跟辅助档一样，不进聊天主链。
import fs from 'fs';

const PATCH = '/home/user/.dsh/profiles/desktop/cordis.patch.yml';
const text = fs.readFileSync(PATCH, 'utf8');

let pass = 0, fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (detail ? ' | ' + detail : '')); }
}

// 定位 vision-router 的 config 块
const start = text.indexOf('- id: vision-router');
check('vision-router 块存在', start >= 0);
const tail = text.slice(start + 1);
const next = tail.search(/\n\s*- (id|insert):/);
const block = next >= 0 ? tail.slice(0, next) : tail;

// 智谱看图专用档必须在 httpProviders 段
const hpIdx = block.indexOf('httpProviders:');
check('config 内有 httpProviders 段', hpIdx >= 0);
const hpBlock = hpIdx >= 0 ? block.slice(hpIdx) : '';

check('httpProviders 含智谱 glm-4v-flash 看图专用档',
  /name\s*:\s*["']?zhipu-glm-4v-flash/.test(hpBlock));
check('智谱档 baseURL 指向 open.bigmodel.cn OpenAI 兼容端点',
  /baseURL\s*:\s*https:\/\/open\.bigmodel\.cn\/api\/paas\/v4/.test(hpBlock));
check('智谱档 model 是 glm-4v-flash（免费视觉16K）',
  /model\s*:\s*["']?glm-4v-flash/.test(hpBlock));
check('智谱档 apiKeyEnv 指向 ZHIPU_API_KEY',
  /apiKeyEnv\s*:\s*["']?ZHIPU_API_KEY/.test(hpBlock));

// 不能破坏现有主档与免费优先
check('火山方舟豆包 lite 主档仍在',
  /model\s*:\s*["']?doubao-seed-2-1-lite/.test(hpBlock));
check('apiKeyEnv 仍保留 VOLC_ARK_API_KEY',
  /apiKeyEnv\s*:\s*["']?VOLC_ARK_API_KEY/.test(hpBlock));
check('免费云优先未被破坏（freeCloudFirst 仍为 true）',
  /freeCloudFirst\s*:\s*true/.test(block));
check('免费兜底未被破坏（freeFallback 仍为 true）',
  /freeFallback\s*:\s*true/.test(block));

console.log(`\n结果: ${pass} PASS / ${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
