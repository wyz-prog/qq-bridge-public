# qq-mode-console

DSH（DeepSeek Harness）插件：在设置界面里切换 **qq-bridge 的工作模式**。

支持四种模式：`chat`（纯聊天）、`reserved` / `reserved2`（二代仿真，带会话令牌与唤醒配置）、
`closed-agent`（运维 Agent，可读写工作区）。

## 安装

```bash
dsh plugin add qq-mode-console
```

## 依赖

- 需要本机运行着 `qq-bridge-me` 桥接（本插件改的是它的模式配置）
- 依赖 `@deepseek-ai/schemastery` 做配置校验

## 文件

| 文件 | 作用 |
|---|---|
| `lib/index.js` | 服务端：模式读写与校验 |
| `cordis.patch.yml` | DSH bundle 补丁 |

## 许可

MIT
