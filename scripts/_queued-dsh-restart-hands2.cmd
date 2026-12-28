@echo off
cd /d /srv/qq-bridge
node scripts\ops.mjs dsh-restart --idle-minutes 1 --timeout-minutes 300 >> "/srv/qq-bridge\logs\idle-restart-hands2-20261219.log" 2>&1
