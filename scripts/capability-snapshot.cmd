@echo off
cd /d /srv/qq-bridge
node scripts\capability-audit.mjs --days 1 >> state\capability-snapshots.log 2>&1