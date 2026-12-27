@echo off
cd /d /srv/qq-bridge
node scripts\ops.mjs restart --idle-minutes 2 --timeout-minutes 240 >> "/srv/qq-bridge\logs\idle-bridge-restart-bareexe-20261219.log" 2>&1
