// 路径软化（softenLocalPaths）回归测试。
//
// 背景：小吉常把屋里的文件以 Markdown 链接形式发出，形如
//   [门.md](<<用户目录>\.dsh\worlds\default\room\门.md>)
// 旧逻辑命中 SENSITIVE_RE 后**整条回复丢弃**，老大只看到一条「被安全策略拦截」提示。
// 现在改为：本地路径就地改写为可读文本照常发出；凭据仍然整条硬拦。
import { softenLocalPaths, looksLikeLocalPath, SENSITIVE_RE } from '../src/sensitive.js';

let failed = 0;
function assert(cond, label, extra = '') {
  if (cond) console.log(`✅ ${label}`);
  else { console.error(`❌ ${label}${extra ? ' → ' + extra : ''}`); failed += 1; }
}

// ── 1. Markdown 链接：只留锚文本 ─────────────────────────────────────────
{
  const src = '写了一点东西，放在屋里了：[门.md](</home/user\\.dsh\\worlds\\default\\room\\门.md>)。写得短。';
  const { text, changed } = softenLocalPaths(src);
  assert(changed, '链接形式的本地路径被识别');
  assert(text === '写了一点东西，放在屋里了：门.md。写得短。', '链接只留锚文本，其余文字完整保留', text);
  assert(!SENSITIVE_RE.test(text), '改写后不再命中敏感规则（能正常发出）');
}

// ── 2. 正斜杠形式（她两种都写过）────────────────────────────────────────
{
  const src = '今天这页写完了：[2026-10-28](</home/user/.dsh/worlds/default/diary/2026-10-28.md>)';
  const { text } = softenLocalPaths(src);
  assert(text === '今天这页写完了：2026-10-28', '前斜杠路径同样被改写', text);
}

// ── 3. 无尖括号的普通链接语法 ────────────────────────────────────────────
{
  const src = '改好了：[AGENTS.md](/home/user\\Documents\\deepseek-harness\\default-workspace\\AGENTS.md)';
  const { text } = softenLocalPaths(src);
  assert(text === '改好了：AGENTS.md', '无尖括号的本地路径链接也被改写', text);
}

// ── 4. 图片语法 / 锚文本为空 → 退回文件名（去扩展名）────────────────────
{
  const src = '![新头像](</home/user\\.dsh\\worlds\\default\\room\\头像-小吉.png>)';
  const { text } = softenLocalPaths(src);
  assert(text === '新头像', '图片语法转成纯文字（不残留半截 ![]）', text);
  assert(!text.includes('C:\\'), '不残留任何盘符路径', text);

  const empty = softenLocalPaths('![](</home/user\\.dsh\\worlds\\default\\room\\头像-小吉.png>)');
  assert(empty.text === '头像-小吉', '锚文本为空时退回文件名（去扩展名）', empty.text);
}

// ── 5. 散落在正文里的路径 → [本地文件] ───────────────────────────────────
{
  const src = '文件已经放在 /home/user\\.dsh\\worlds\\default\\room\\门.md 里面了';
  const { text, changed } = softenLocalPaths(src);
  assert(changed && text === '文件已经放在 [本地文件] 里面了', '散落路径打码为 [本地文件]', text);
}

// ── 6. 普通链接与正常文字不受影响 ────────────────────────────────────────
{
  const cases = [
    '[百度](https://www.baidu.com) 搜一下',
    '看这个 [文档](https://example.com/a/b?c=1)',
    '今天 13:40 开始，D 盘不够了就 C 盘',
    '版本 v1.2.3 已发布',
  ];
  for (const c of cases) {
    const { text, changed } = softenLocalPaths(c);
    assert(!changed && text === c, `普通内容零改动：${c.slice(0, 22)}`, text);
  }
}

// ── 7. 凭据不受软化影响，仍被硬拦 ───────────────────────────────────────
{
  const creds = [
    'key 是 sk-abcdefghijklmnopqrstuvwxyz012345',
    'password: hunter2',
    'token=abc123def456',
  ];
  for (const c of creds) {
    const { text } = softenLocalPaths(c);
    assert(SENSITIVE_RE.test(text), `凭据改写后仍命中（照旧整条拦）：${c.slice(0, 24)}`);
  }
}

// ── 8. 混合场景：一条消息里既有链接又有散落路径 ──────────────────────────
{
  const src = '看 [门.md](<C:\\a\\门.md>)，原文件在 D:/work/门.md 里';
  const { text } = softenLocalPaths(src);
  assert(text === '看 门.md，原文件在 [本地文件] 里', '混合场景正确处理', text);
}

// ── 9. 边界：空串 / 无路径 / 只有路径 ────────────────────────────────────
{
  assert(softenLocalPaths('').text === '', '空串不出错');
  assert(softenLocalPaths('普通一句话').changed === false, '无路径时 changed=false');
  const only = softenLocalPaths('C:\\Windows\\System32\\cmd.exe');
  assert(only.text === '[本地文件]', '纯路径整体打码', only.text);
}

// ── 10. looksLikeLocalPath 的判定边界 ────────────────────────────────────
{
  assert(looksLikeLocalPath('C:\\Users\\x'), 'C 盘路径为真');
  assert(looksLikeLocalPath('D:/qq-bridge/x.md'), 'D 盘前斜杠为真');
  assert(looksLikeLocalPath('/home/user/x'), '/home 为真');
  assert(!looksLikeLocalPath('https://a.com/x'), 'https 链接为假');
  assert(!looksLikeLocalPath('门.md'), '裸文件名为假');
  assert(!looksLikeLocalPath('13:40'), '时间格式为假（不误伤聊天）');
}

console.log('');
if (failed === 0) console.log('🎉 路径软化测试全部通过');
else { console.error(`❌ ${failed} 项失败`); process.exit(1); }
