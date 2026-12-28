// 验证 vision-router 配置的 key 通道：apiKeyEnv 变量名 -> process.env -> 火山方舟
import fs from 'fs';
const patch = fs.readFileSync('/home/user/.dsh/profiles/desktop/cordis.patch.yml','utf8');
const m = patch.match(/apiKeyEnv:\s*(VOLC_ARK_API_KEY)/);
const varName = m?.[1] || 'VOLC_ARK_API_KEY';
const key = process.env[varName];
console.log('apiKeyEnv 变量名:', varName);
console.log('env 是否读到 key:', key ? ('是, 长度'+key.length+', 前缀'+key.slice(0,3)) : '否');
