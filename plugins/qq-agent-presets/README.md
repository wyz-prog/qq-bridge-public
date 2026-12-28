# qq-agent-presets

DSH（DeepSeek Harness）agent preset 合集，给 QQ 机器人做人格与权限分层。

## 包含的 preset

| preset | 用途 |
|---|---|
| `qq-chat` | 群聊人格，只读工具面 |
| `qq-chat-v2` | 二代仿真群聊人格（带更多社交工具） |
| `qq-agent-readonly` | L1 运维：只读，不能改文件 |
| `qq-agent-workspace` | L2 运维：可读写工作区 |
| `qq-agent-full` | L3 运维：高权限（需 TOTP 确认） |

## 安装

```bash
dsh plugin add qq-agent-presets
```

装完在 DSH 的 agent 预设下拉里就能选到。

## 安全说明

`qq-tool-restrict.mjs` 是群聊与运维 preset 共用的**工具守卫**：它在工具调用前按当前 preset
的限制过滤工具面，避免群聊人格误用高权限工具。

注意：preset 补丁里以 **裸说明符** `qq-agent-presets/qq-tool-restrict.mjs` 引用它，按 profile 的
`node_modules` 解析。**改包名（例如改成 scoped `@you/qq-agent-presets`）必须同步改这里的说明符**，
否则守卫加载不到、preset 会在无守卫状态下运行。

## 文件

| 文件 | 作用 |
|---|---|
| `presets/*.patch.yml` | 每个 preset 的 bundle 补丁 |
| `compat/dsh-021-team.patch.yml` | DSH 0.2.1 的 agent-team 兼容补丁 |
| `qq-tool-restrict.mjs` | 工具守卫（核心） |
| `qq-approval-gate.mjs` | 审批门 |
| `protected-paths.mjs` | 受保护路径表 |
| `qq-native-team-filter.mjs` | agent-team 工具过滤 |
| `qq-team-tools-context.mjs` | agent-team 上下文注入 |

## 许可

MIT
