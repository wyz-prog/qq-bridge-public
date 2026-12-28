/**
 * CLI 的 `--lang=en` 选择器（2026-12-27 抽出）。
 *
 * 为什么集中一份：privacy-scan 先做了 pickLang，spawn-safety / json-parse-gate
 * 等包要同一个判定，各带一份实现就是复制粘贴。这里只放「怎么判断语言」，
 * 文案表仍留在各包自己的 lang 文件里（每个包的文案是它自己的领域知识）。
 *
 * 默认中文是硬约束：仓里各道闸与断言吃的是中文输出，切英文必须是显式选择。
 */

/**
 * 造一个选择器：`--lang=en` 或 `<envKey>=en` 才返回 'en'，其余一律 'zh'。
 * @param {string} envKey 该包专属的环境变量名，如 'PRIVACY_SCAN_LANG'
 */
export function makePickLang(envKey) {
  return function pickLang(argv = process.argv.slice(2), env = process.env) {
    const a = argv.find((x) => x.startsWith('--lang='));
    const raw = (a ? a.slice('--lang='.length) : env[envKey] || '').trim().toLowerCase();
    return raw.startsWith('en') ? 'en' : 'zh';
  };
}
