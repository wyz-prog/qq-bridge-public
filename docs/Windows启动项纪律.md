# Windows 启动项纪律（从 AGENTS.md 拆出，2026-12-11）

> 本文件是 AGENTS.md 的细则，正文逐行保留，只加了这一行头。

## 第 1 条：启动文件夹纪律（2026-11-22，用户投诉「开机弹选取应用 / 弹记事本」）

**不许在原地改后缀来停用启动项。**

Windows 登录时 Explorer 会对 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup` 下的**每一个文件**做一次 `ShellExecute("open")`。所以：

| 留在 Startup 的东西 | 登录时的表现 |
|---|---|
| `.vbs` / `.bat` / `.lnk` / `.exe` | 正常跑 |
| `x.vbs.bak` / `x.bat.bak` / `.ps1` | **弹记事本**（还会顺手恢复 `TabState` 里的旧标签页） |
| `x.bat.disabled-20261028` / `x.lnk.disabled-by-bridge` | **弹「选取应用」对话框**（无 ProgId，ShellExecute 退回 OpenWith） |

2026-11-22 22:08~22:09 开机实测：Startup 里 5 个 `.bak` + 5 个 `.disabled-*` 残留 → 5 次「选取应用」+ 1 个带 4 个旧标签页的记事本窗口。证据链：`OpenWith.exe` 父进程恒为 `svchost.exe(1720) -Embedding`（Shell COM 激活）；`LocalState\TabState\*.bin` 里记录的路径全部落在 Startup 目录下；`HKCR\.bak`、`HKCR\.bak-20261119`、`HKCR\.disabled-*` 默认 ProgId 全为空。

**正确做法**：停用/备份启动项一律**搬出** Startup 目录，落到 `/srv/agent-data\_archive\startup-hygiene-<时间戳>\`，并在 `/srv/qq-bridge\state\startup-hygiene.log` 留痕。

**自动兜底**：`scripts/startup-hygiene.mjs`（白名单 + 复制校验 + 归档，幂等），已挂在 `boot-all.bat` 第 0 步。手动：`node scripts/startup-hygiene.mjs --dry-run` 先看，再去掉 `--dry-run`。**注意 `.ps1` 也在白名单外**——本机 `HKCR\.ps1` 没有默认 ProgId，放进 Startup 同样会弹。

记事本的旧标签页不是记事本自己的锅：`%LOCALAPPDATA%\Packages\Microsoft.WindowsNotepad_8wekyb3d8bbwe\LocalState\TabState\*.bin` 里每个文件是一条「打开过的文件 + 光标位置」，记事本一启动就按它恢复。清掉这些 `.bin` 即可让历史标签页彻底消失（本次已归档 15 个到 `_archive\startup-hygiene-20261122\notepad-tabstate\`）。
