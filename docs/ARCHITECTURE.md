# ARCHITECTURE —— qq-bridge 的骨架地图

> 这一页回答四件事：**谁在跑、依赖朝哪边流、状态放哪、加东西往哪加**。
> 只写骨架，细节在 `docs/FOLDER_MAP.md`（目录逐条说明）和 `docs/adr/`（为什么这么定）。
> 最后核对：2026-12-11。数字变化很快，`npm run verify` 输出的才是现值。

## 一、跑起来是什么形状

```
SnowLuma / OneBot v11（QQ）
        │  收发消息
        ▼
   src/bridge.js  ← 唯一入口，也是唯一允许 import 所有人的文件
        │  ├─▶ src/dsh-client.js      与 DSH 的 Cookie 鉴权 + slash-RPC 通道
        │  ├─▶ src/mcp-*.js           三个 MCP server（工具面对 DSH 暴露）
        │  ├─▶ src/*-lib.js           领域逻辑：情绪/人格/经验/命线/自我/口味/黑话
        │  └─▶ src/token-ledger.js    配额与用量账本
        ▼
   DSH（DeepSeek Harness）→ 上游模型
        │
        └─▶ public/console.html      本地控制台 127.0.0.1:3100（运维入口）
```

`dsh/` 是要装进 DSH 的 preset 源，`plugins/` 是 DSH 插件，两者都不在桥接进程里跑。

## 二、依赖方向（唯一一条硬规则）

```
bridge.js  ──import──▶  src/* 任意模块        ✅
src/*      ──import──▶  bridge.js             ❌ 绝对禁止（含动态 import）
src/A      ──import──▶  src/B                 ⚠️ 允许但应避免，优先下沉到公共模块
```

理由与自测见 `docs/adr/0004`。判据由 `scripts/arch-gate.mjs` 的 `scanLayering()` 执行，期望输出"反向依赖 0 处"。

## 三、状态放哪

跨模块共享的运行时状态全部在单一容器 `APP_STATE`，由 `bridge.js` 初始化后注入；模块不自己起模块级单例，也不 import 别人只为读变量。理由见 `docs/adr/0001`。

容器按域分组：会话 / 人格 / 配额 / 媒体 / 情绪。**新增字段要在这里或 ADR 里登记一行**，因为容器是隐式契约，重命名不会有编译错误。

持久化：`state/`（gitignore，用户数据，绝不删除）。

## 四、当前体量（2026-12-11 实测）

| 指标 | 数值 | 上限 |
| --- | --- | --- |
| `src/` 文件数 / 总行数 | 227 / 110,850 | — |
| `src/bridge.js` | 42,011 行 / 上限 42,011 | 棘轮，见 ADR-0002。12-11 一路下行：42,218 → 42,055（抽 `text-split.js`）→ 42,011（抽 `thought-harvest.js`）。中途因另一会话在改视觉/群聊逻辑涨到 42,080，那批改动已一并入库。并发编辑期间用 `--committed` 只量 HEAD（ADR-0008） |
| 上帝文件（>800 行且有大量定义） | **7** | 不许新增。12-11 晚拆掉 `life-line-lib`（1,651 行 / 55 定义 → 4 个模块） |
| 巨型文件（>800 行） | 6 | 不许新增 |
| 同名重复工具组（`readJson`×7、`bigrams`×8…） | 10 组 | 不许变多 |
| 架构评分 | 57 / 100 | 只升不降 |

**已经抽出去的模块**：

| 模块 | 规模 | 自由变量 | 干什么 |
| --- | --- | --- | --- |
| `src/text-split.js` | 164 行 / 5 个函数 | 0 | 把一条 AI 回复切成几条 QQ 消息（URL 占位符保护、CJK 空格规则） |
| `src/thought-harvest.js` | 73 行 / 1 个函数 | 0 | 从最近消息里捡"可以主动开口"的由头（问题 / 承诺 / 事件 / 自己的事） |
| `src/life-line-core.js` | 285 行 / 21 个定义 | 0 | 人生线底座：KINDS/KIND_BASE、五张 cue 词表、bigrams / jaccard / keyHitRate、sha1 |
| `src/life-line-store.js` | 190 行 / 7 个定义 | 2（clampInt/clampNum） | 人生线存储：LIFE_DEFAULTS、配置解析、目录、EMPTY_STORE、load / save |
| `src/life-line-extract.js` | 745 行 / 14 个定义 | 17 | 人生线抽取：分句、摘句、分类、章节、extractFromDiaries、增删、衰减、重建 |

`life-line-lib.js` 本身从 1,651 行降到 ~450 行，只剩检索（`parseCues` / `recallLife` / `touch` / `build*` / `list*` / `stats` / `gaps`）与对外唯一入口——四个模块的名字在文件末尾统一转出，`bridge.js`、`audit-bridge-harness`、`test-life-line` 的 import 一行都不用改。

搬家方式与顺序见 `docs/adr/0007`；第二次起用通用工具 `scripts/codemod-extract.mjs`（自动生成模块 + 保真校验 + 写前 SHA 锁），搬前先用 `scripts/free-vars-range.mjs` 算"这段要 import 谁"。接着该抽的是媒体取图（508 行，平均 6.2 个自由变量），再往后才是配额（1,258 行 / 7.1）。

## 五、加东西往哪加

1. **先查**：`docs/加功能规范-健康加法-20261211.md` 的决策树（新能力 / 改现有 / 修 bug 三条路）。
2. **默认加新模块**，不改 `bridge.js`：新模块 + 一条判据 + 在 `bridge.js` 里一行接线。
3. **净增 ≤ 0**：加 100 行就要在别处减 100 行，减不掉就先拆。
4. **一个文件同一时间只许一个 agent 改**。`bridge.js` 2026-12-11 实测在 13:59 与 14:31 被两个不同会话各改过一次，行数从 42,203 漂到 42,218——这是硬上限频繁撞红的真实原因。
5. **改完跑 `npm run verify:changed`**；提交前跑 `npm run verify`。

## 六、判据在哪些文件

| 判据 | 位置 | 一句话 |
| --- | --- | --- |
| 语法可解析 | `scripts/verify.mjs` + `scripts/syntax-baseline.json` | 251 个文件逐个 `node --check`，已知坏文件 5 个且只许变少 |
| 架构棘轮 | `scripts/arch-gate.mjs` + `scripts/arch-baseline.json` | 评分/上帝文件/重复组/分层/bridge 行数 |
| 静态检查 | `eslint.config.mjs` + `eslint-suppressions.json` | 只 4 条规则，存量抑制，只拦新增 |
| 核心测试 | `npm run check:core`（verify 内部直接读 package.json 的脚本串跑，不经 npm，见 2026-12-11 修复） | 17 项（控制台静态、md、角色卡、加固、身份一致性、架构守卫，以及 11 组 `node --test` 纯本地用例） |
| 覆盖率棘轮 | `scripts/coverage-gate.mjs` + `scripts/coverage-baseline.json` | 逐文件行/函数只许涨；分支只看平均值（容差 0.5pp，避免等价重构被误判）。当前 7 个文件：行 99.9%、分支 86.0% |
| harness 层测试 | `node scripts/run-harness-tests.mjs`（或 `npm run test:harness`） | 45 个脚本；2026-12-11 修好注入自检后首次能整层跑；`verify --with-harness` 会带上它（约 5 分钟，默认不跑） |
| 镜像同步 | `scripts/mirror-push.mjs` | 白名单单向同步到私有仓 `<owner>/private-mirror`。用 `git fetch`+`read-tree` 搬树（不用 tar：tar 把中文文件名按本机 ANSI 解码成乱码，还受 autocrlf 影响把 LF 变 CRLF）；推送前比对「镜像树 vs 源树」集合，对不上直接拒绝推送 |
| 决策文档 | `scripts/verify.mjs` 的 docs 步 | ADR 四段齐全、`ARCHITECTURE.md` 存在、`AGENTS.md` ≤130 行（入口不是百科全书）、`AGENTS.md` 索引里写的 `docs/*.md` 必须存在（2026-12-11 加，已有反向验证） |
| 耗时趋势 | `scripts/verify.mjs --trend` + `.task-state/verify-history.jsonl` | 每次全量跑完追加一行（各步耗时 + 总时长 + sha），`--trend` 打印最近 8 次并在比中位数慢 50% 时标 ⚠（历史不足 3 次不判断）。回答"判据红没红"之外的第二个问题：「是不是越来越慢」——慢到自己不想跑，门禁等于没有。CI 每次上传成 artifact |
| 模块准入 | `scripts/module-gate.mjs`（verify 第 3 步） | 三条规则只拦新增：R1 `src/` 下不许 import `bridge.js`（反向依赖会把拆分的路堵死）、R2 单文件 ≤800 行（别等它长成第二个 bridge.js）、R3 必须有测试锚点或进覆盖率基线（没测试的模块等于没人知道的模块）。存量在 `scripts/module-baseline.json` 登记，基线只该变小；反向验证过：新建一个 `import bridge.js` 的文件立刻红在 R1 |
| 提交前 | `.githooks/pre-commit` | 垃圾文件拦截 / 密钥扫描 / 检索戳 / 计划戳 / 调研戳 |
| 远端 | `.github/workflows/verify.yml` | 推送即跑 `npm run verify`（**不带** `--fast`：带就等于跳过核心测试与覆盖率，CI 只验「长得对」不验「跑得对」）。2026-12-11 首次真跑，修了门禁依赖本机路径、中文文件名乱码、缺夹具的用例，第七次跑全绿 |

## 七、提交节奏

2026-12-11 把积压的 1,294 条改动按域收了四批（`src` 211 / `scripts` 738 / `docs+plugins` 76 / 配置 5），剩 ~297 条全部是 `knowledge-base/`、`identity/`、`constitution/` 这类个人内容——**不入库是判断，不是遗漏**，等明确仓库公开范围后再定。

同时补了 `.gitignore` 的体积与凭据口径：`backups/`（324MB）、`desktop-app/`（324MB）、`models/`（39MB）、`.task-state/`、`config.backup-*`（实测该备份含 2 处 token，原规则只写了 `config.json.*`，挡不住这个命名）。

## 七、已知的债（不装作没有）

- `src/` 有 5 个 `.mjs` 解析不了（2026-11-03「三层架构优化」的产物，带伪 front-matter 且 import 了未安装的 `uuid`，只被彼此引用）。记账在 `scripts/syntax-baseline.json`，删文件要人点头。
- 死代码维度只作参考：`arch_guard` 只从 `src` 建图，入口在 `scripts/`、`bridge.js` 有 26 处动态 import。但 `task-queue.js` 在 `src` 内零引用是真的没接线。
- 1280 个改动长期未提交，热点分析（靠提交历史）目前不可用。
- `docs/FOLDER_MAP.md` 里"`bridge.js` 约 10,400 行"是 2026-09 的旧数，实际已 42,218 行；那张表说"QSH 计划拆分"，拆分是 2026-12-10 做的。