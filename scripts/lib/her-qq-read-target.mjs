// 测试脚本定位「她真正在跑的那份插件 / 配置」：同一个开关口径，别每个脚本抄一遍。
// 约定（三个脚本共用，改口径只改这里）：
//   ① HER_QQ_READ_PLUGIN / HER_QQ_READ_PATCH_YML 一旦设了就只认它 —— 不回退默认路径，
//      否则「故意指个不存在的路径」会被静默忽略，测不到缺失分支；
//   ② 传 file:// 或带盘符的字符串都收（fileURLToPath 解码，中文/空格路径不会被编成 %20 判成不存在）；
//   ③ 找不到就返回 null，由调用方决定 FAIL 还是 SKIP —— 本机缺运行态默认应 FAIL，
//      只有显式 HER_QQ_READ_ALLOW_SKIP=1 才放过（干净检出/临时机器走这条）。
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 相对「仓库根」解析：仓库根再往上一级就是 agent-data 所在盘（/srv/qq-bridge → /srv/agent-data）。
// 这里只能有一层 '..'——写两层会解析到盘符根（file:///agent-data/…），fileURLToPath 给出无盘符路径，
// 跨盘符 cwd 时被按当前盘解析成 C:\agent-data\…，测试就找不到插件了。
// 插件 2026-12-27 改名为 her-qq-tools（原名 her-qq-read 只提只读，实际 52 个含发送/写类）。
// 本文件名与两个环境变量名沿用旧名：改名会牵动 CI 注册与基线口径，而它们只是测试内部标识，
// 不影响模型看到的东西，所以只把默认落点改到新目录。
const DEFAULT_PLUGIN = ['..', 'agent-data', '.dsh', 'plugins', 'her-qq-tools', 'lib', 'index.js'];
const DEFAULT_PATCH = ['..', 'agent-data', '.dsh', 'plugins', 'her-qq-tools', 'cordis.patch.yml'];

const toPath = (v) => (String(v).startsWith('file:') ? fileURLToPath(v) : v);

/**
 * @param {URL} root 仓库根（new URL('..', import.meta.url) 之类）
 * @param {string[]} rel 相对仓库根的路径段
 * @param {string|undefined} override 环境变量给的值
 * @returns {string|null} 真实文件路径；override 给了但不存在，或默认路径不存在，都返回 null
 */
const resolve = (root, rel, override) => {
    const target = override ? toPath(override) : fileURLToPath(new URL(rel.join('/'), root));
    return existsSync(target) ? target : null;
};

export const resolvePlugin = (root) => resolve(root, DEFAULT_PLUGIN, process.env.HER_QQ_READ_PLUGIN);
export const resolvePatchYml = (root) => resolve(root, DEFAULT_PATCH, process.env.HER_QQ_READ_PATCH_YML);
export const allowSkip = () => process.env.HER_QQ_READ_ALLOW_SKIP === '1';
/** Windows 绝对路径不能直接 import（会被当 bare specifier），统一转 file URL */
export const importUrl = (p) => pathToFileURL(p).href;