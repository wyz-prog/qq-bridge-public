#!/usr/bin/env node
// scripts/commit-size.mjs 的自测：判据必须能红，也必须能不红。
import { judge, matchGlob, isAllAllowlisted, isMirrorSyncCommit } from './commit-size.mjs';

let pass = 0;
let fail = 0;
function ok(name, cond) {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}`);
  }
}

const G = ['docs/**', '*.md'];

ok('glob：docs 下任意层命中', matchGlob('docs/a/b.md', 'docs/**'));
ok('glob：* 不跨目录', !matchGlob('docs/a/b.md', 'docs/*'));
ok('glob：顶层 md 命中', matchGlob('README.md', '*.md'));
ok('glob：路径里有点号不被当正则', matchGlob('a.b.js', 'a.b.js'));

const small = { added: 100, deleted: 20, files: ['src/x.js'] };
ok('小 CL 放行', judge(small, G).level === 'ok');

const mid = { added: 300, deleted: 10, files: ['src/x.js'] };
ok('超 250 只提醒不判红', judge(mid, G).level === 'warn');

const big = { added: 900, deleted: 10, files: ['src/x.js'] };
ok('超 800 判红', judge(big, G).level === 'fail');

const bigDoc = { added: 900, deleted: 10, files: ['docs/工程成熟度评估.md'] };
ok('超 800 但全是文档 → 放行', judge(bigDoc, G).level === 'ok');

const mixed = { added: 900, deleted: 10, files: ['docs/a.md', 'src/x.js'] };
ok('文档 + 代码混着来 → 不享受白名单，判红', judge(mixed, G).level === 'fail');

ok('空文件列表不算白名单', isAllAllowlisted([], G) === false);
ok('行数按增删合计', judge({ added: 400, deleted: 400, files: ['src/x.js'] }, G).lines === 800);

// 判红时说明里必须带"拆"，否则看的人不知道该怎么办
ok('判红文案给出动作', /拆/.test(judge(big, G).why));

// 镜像 sync 提交必须被识别：它的 diff 混着多个人的提交，量它只会红在"这段时间大家都在改"
ok('识别镜像 sync 提交', isMirrorSyncCommit('sync: qq-bridge@7246d18 — refactor(routes): 第四十二刀 …'));
ok('普通提交不当成镜像提交', !isMirrorSyncCommit('refactor(routes): 第四十二刀 管理端表情库四端点搬出'));
ok('带 sync 字样但不是 qq-bridge 同步的也不算', !isMirrorSyncCommit('chore: sync docs'));

console.log(`\n${fail ? '✗' : '✓'} ${pass}/${pass + fail} 条通过`);
process.exit(fail ? 1 : 0);