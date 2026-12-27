@echo off
cd /d /srv/qq-bridge
node scripts\ops.mjs dsh-restart --idle-minutes 3 --timeout-minutes 240 >> "/srv/qq-bridge\logs\idle-restart-hands-20261219.log" 2>&1
