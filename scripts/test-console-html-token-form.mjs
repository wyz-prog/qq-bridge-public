// 断言控制台令牌表单页模块的形态：从 bridge.js 的 startConsoleServer 搬出后
// 内容必须原样（逐字节一致另行由 verify-token-form.mjs 校验），这里守住结构契约。
import assert from 'node:assert/strict';
import { TOKEN_FORM_HTML } from '../src/console-html-token-form.js';

assert.ok(TOKEN_FORM_HTML.startsWith('<!doctype html>'), '必须以 <!doctype html> 开头');
assert.ok(TOKEN_FORM_HTML.includes('桥接控制台'), '标题必须是桥接控制台');
assert.ok(TOKEN_FORM_HTML.includes('/srv/\qq-bridge\\state\\console-token'), '令牌文件路径必须保持原样（运行时单反斜杠）');
assert.ok(TOKEN_FORM_HTML.includes("var K = 'consoleToken', TRY = 'consoleTokenReplay'"), 'localStorage 自愈脚本必须完整');
assert.ok(TOKEN_FORM_HTML.includes('location.replace('), '重放逻辑必须在');
assert.ok(TOKEN_FORM_HTML.trimEnd().endsWith('</script>'), '必须以 </script> 收尾');
assert.ok(!/\$\{/.test(TOKEN_FORM_HTML), '不允许残留插值：搬出后是纯静态字符串');

console.log('✓ test-console-html-token-form：7 条断言通过');