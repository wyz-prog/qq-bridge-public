# 0005 判据收敛到一条 `npm run verify`，本地跑的就是 CI 那套

- 状态：已采纳（2026-12-11）
- 决策人：魏衍喆
- 关联：`scripts/verify.mjs`、`eslint.config.mjs`、`eslint-suppressions.json`、`scripts/syntax-baseline.json`

## 背景

仓库里有 90 个 npm script、440 个 `test*.mjs`，但没有一条命令能回答"现在这个状态能不能提交"。实际后果：改动跑不跑判据全凭记性；`const count` 被 `old_string` 吃掉那次，`node --check` 照样过，运行时 ReferenceError，接口 500。

社区对照（2026-12-11 调研）：`lint`、`modelroom`、`verifika` 三个项目都是 `npm run verify` 一条命令，CI 跑**同一个文件**，不复制步骤；`verifika` 再拆一层"只跑受我改动影响的检查"，用来对付脚本多跑不完的问题。

## 决策

1. 新增 `scripts/verify.mjs`，五个步骤：**语法 → 架构棘轮 → lint → 核心测试 → 决策文档**，第一个红的就停。
2. 本地和 CI 调用同一个文件；`npm test` 之类的旧入口全部保留，不改语义。
3. 提供 `--changed`（只跑受改动影响的，秒级）与 `--fast`（跳过测试）两种快跑法。日常改完用 `--changed`，提交前跑全量。
4. lint 只开 4 条规则：`no-undef`、`no-dupe-keys`、`no-unreachable`、`no-unused-vars`。存量 1,088 条违规一次性落进 `eslint-suppressions.json`，只拦**新增**。
5. 语法解析不了的 5 个文件记进 `scripts/syntax-baseline.json`，集合只许变小。

## 后果

- 好：可提交/不可提交变成一个退出码，agent 也能自查。
- 好：lint 基线不做"全绿"，避免红一片之后被人整体关掉。
- 坏：`--suppress-all` 的基线如果永远不减，就变成自我安慰（社区里用 betterer 的团队踩过这个坑：基线太大，评审者直接忽略报告）。所以 `verify` 的 docs 步和 `npm run lint:prune` 要定期收紧，规则数不许再加，只许在存量降到 0 时把对应规则升为无基线。
- 坏：全量 `verify` 约 20–25 秒（语法步 251 个文件并发 8 路）。可以接受，但不要塞进每次保存。

## 验证

```
npm run verify:changed   # 改一个文件后应 <3 秒返回
npm run verify           # 全量，期望 5 步全绿
```

自测红路：在任意 `src` 文件里写 `const x = undefinedVar;` → `--changed` 应立即报 `no-undef`；删掉后回绿。