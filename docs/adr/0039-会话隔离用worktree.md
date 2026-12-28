# 0039 会话隔离用 worktree：租约让人排队，worktree 让人并行

- 状态：已采纳（2026-12-12）
- 决策人：主 agent
- 关联：`scripts/worktree-session.mjs`、`scripts/task-lease.mjs`、`scripts/lease-commit-gate.mjs`、ADR-0038

## 背景

先是提交边界出事（ADR-0037/0038），再往下追，根因不在提交那一刻：**多个会话共用 `D:/qq-bridge` 一个工作树**。A 正在改文件，B 的写入直接落盘覆盖——这不是"以后能解冲突"的 merge conflict，是当场丢数据，而且没有任何报错。租约闸管的是"谁先占"，管不住"没占的人也照写不误"（豆包这条链路的写入不经过 hook）。

社区 2026 年的口径很一致：git worktree 是并行 agent 的隔离原语。

- Claude Code 有 `--worktree` 开关和子 agent 的 `isolation: worktree`；Codex、Cursor 也已内置
- worktree 隔离**工作文件 + 暂存区 + HEAD**，共享同一个 `.git` 对象库，不复制仓库；一个树里提交，别的树立刻可见
- 核心收益是**把静默覆盖换成可见的 merge 冲突**，冲突被推到合并时，可以被审查
- GitButler 的虚拟分支是另一条路（单工作树多分支），但它自己的文档承认"文件重叠会出现 race 和干扰"，重叠时 worktree 或串行更安全——我们正是重叠场景

本仓库比通用场景多两个约束：桥接进程在主目录跑（运行中的进程读的是主目录）；`state/` 是活数据、`config.json` 含凭据且不进 git。

## 决策

1. 每个需要改码的会话开一个 worktree：`node scripts/worktree-session.mjs create <名字>` → `D:/qq-bridge-wt/<名字>`，分支 `wt/<名字>`，从当前 HEAD 起。
2. `node_modules`、`state`、`config.json` 用 **junction** 指回主目录。理由：依赖不必重装；`state` 让记忆类门禁能跑（实测 `memory-metrics` / `restore-drill` / `memory-bench` 三步都 PASS）；`config.json` 不进 git 但跑脚本要用。
3. 分工写死：**worktree 里只做"改码 + 只读验证"，合并回 `baseline-clean` 之后，在主目录重启桥接**。运行中的桥接永远不读 worktree。
4. `remove` 不允许 `--force`：工作树有未提交改动就拒绝，先把改动处理掉。删之前先拆 junction，免得上游链接被 `worktree remove` 顺着删到主目录。
5. 租约不撤：租约管"同一文件同一时刻只许一个人在写"（含跨 worktree 的语义冲突），worktree 管"物理上不共享文件"。

## 后果

- 好：并行改码不再互相覆盖；冲突变成 merge 时可见的 git 冲突；`state` 走 junction，记忆门禁在 worktree 里也能跑全（实测三步 PASS）。
- 坏：**`state` 是双向 junction，会写 state 的测试（如写入侧审计、`--update` 基准）在 worktree 里跑就会污染主目录**，这类操作必须回主目录；`node_modules` 共享意味着一次依赖升级对所有树立即生效（升级半途时所有树都处于半坏状态）；每个树占一份源码磁盘。另外仓库里还躺着 4 个 `D:/agent-data/tmp-*` 历史 worktree（其中一个 `tmp-lintcheck` 状态 locked），属清理债，删之前要确认没进程占着。

## 验证

```bash
node scripts/worktree-session.mjs create studio
# ✓ 工作树 /srv/qq-bridge-wt\studio，分支 wt/studio，已接回主目录：node_modules、state、config.json

cd /srv/qq-bridge-wt\studio
node scripts/verify.mjs --only=syntax          # PASS 290 个文件
node scripts/verify.mjs --only=arch            # PASS 41843 行（上限 41843）
node scripts/verify.mjs --only=memory-metrics  # PASS 轮 500 · 覆盖 38.8%
node scripts/verify.mjs --only=restore-drill   # PASS 备份 196 条 · 3/3 份可用
node scripts/verify.mjs --only=memory-bench    # PASS Recall 0.4672 · 人工子集 0.5946

node scripts/worktree-session.mjs remove studio   # ✓ 已删除
```