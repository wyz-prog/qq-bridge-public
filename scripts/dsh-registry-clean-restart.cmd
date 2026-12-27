@echo off
rem 一次性：空闲时段重启 DSH，让 restart-dsh-when-idle.mjs 在「DSH 死透的窗口」里
rem 跑 dsh-registry-clean.mjs --apply，清掉 workspace.json 里那条点不开的死条目。
rem 为什么必须走这条：workspace.json 是 DSH 内存态周期回写，活着改会被写回（12-14 清过、12-16 又出现）。
rem --force 跳过「该不该重启」自检（这次不是为了热文件，是为了清登记）；
rem --idle-minutes 10 等 10 分钟安静，--timeout-minutes 90 最多等 90 分钟，等不到就不动。
rem 2026-12-16 01:26 建，跑成功一次后由人工删除计划任务 DSH-Registry-Clean-Restart。
setlocal
set "NODE_EXE=/srv/tools\node\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node.exe"
cd /d "/srv/qq-bridge"
"%NODE_EXE%" "/srv/qq-bridge\scripts\ops.mjs" dsh-restart --force --idle-minutes 10 --timeout-minutes 90 --reason=registry-dead-entry-clean
exit /b %errorlevel%
