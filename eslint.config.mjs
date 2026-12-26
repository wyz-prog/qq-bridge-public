// ESLint 最小化配置 —— 只开 4 条"能当场抓住运行时崩溃"的规则。
//
// 设计原则（2026-12-11）：
// 1. 不做风格检查。风格之争会让人关掉整个 linter，等于把 no-undef 也一起关掉。
// 2. 只留"会在运行时炸"的四条：未定义变量、重复键、不可达代码、声明了没用到的变量。
// 3. 存量违规靠 `--suppress-all` 的 bulk suppressions 基线吃掉（eslint-suppressions.json），
//    只让新增违规失败。基线只允许变小，见 docs/加功能规范-健康加法-20261211.md。
// 4. 新增规则前先问：这条规则拦下的错误，能不能让 bridge 起不来或让接口 500？
//    不能就别加，加了就是噪音。

const NODE_GLOBALS = Object.fromEntries(
  [
    'process', 'console', 'Buffer', 'global', 'globalThis', 'require', 'module', 'exports',
    '__dirname', '__filename', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
    'setImmediate', 'clearImmediate', 'queueMicrotask', 'structuredClone', 'fetch',
    'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'AbortController', 'AbortSignal',
    'crypto', 'performance', 'atob', 'btoa', 'Blob', 'FormData', 'Headers', 'Request', 'Response',
    'WebSocket', 'EventTarget', 'Event', 'MessageChannel', 'MessagePort',
  ].map((name) => [name, 'readonly']),
);

export default [
  {
    ignores: [
      'archive/**', // 归档区：历史实验，语法本身就不完整，不进 lint
      'node_modules/**',
      '.trash/**',
      'backups/**',
      'tmp/**',
      'state/**',
      'audio/**',
      'assets/**',
      'knowledge-base/**',
      'public/**',
      '.task-state/**',
      '.npm-cache/**',
      '**/*.bak',
      '**/*.bak-*',
      '**/*.bak.*',
      'scripts/fixtures/**',
      // 2026-12-11：原来这里还 ignore 了 5 个解析不了的 .mjs（2026-11-03「三层架构优化」那批
      // 带伪 front-matter、import 未安装 uuid 的文件）。它们运行时零引用，已整体归档到
      // archive/legacy-three-layer/，不在 lint 范围，这 5 条一并删掉。
    ],
  },
  {
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: NODE_GLOBALS,
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'off',
    },
    rules: {
      'no-undef': 'error',
      'no-dupe-keys': 'error',
      'no-unreachable': 'error',
      'no-unused-vars': ['error', {
        args: 'none',
        caughtErrors: 'none',
        ignoreRestSiblings: true,
        varsIgnorePattern: '^_',
      }],
    },
  },
  {
    // 这几个脚本会把代码字符串丢进浏览器执行 / 在页面上下文里跑，window、document 是它们的一等公民。
    files: [
      'scripts/test-console-ui.mjs',
      'scripts/test-console-browser.mjs',
      'scripts/shot-ctxring.mjs',
      'scripts/preview-homecoming.mjs',
    ],
    languageOptions: {
      globals: {
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        self: 'readonly',
        localStorage: 'readonly',
        history: 'readonly',
        location: 'readonly',
        getComputedStyle: 'readonly',
        MutationObserver: 'readonly',
        requestAnimationFrame: 'readonly',
        XMLHttpRequest: 'readonly',
        Element: 'readonly',
      },
    },
  },
];