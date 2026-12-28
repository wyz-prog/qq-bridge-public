@echo off
cd /d /srv/qq-bridge
node scripts\restart-when-idle.mjs --idle-minutes 1 --timeout-minutes 300 >> "/srv/qq-bridge\logs\idle-bridge-restart-bareexe2-20261219.log" 2>&1
