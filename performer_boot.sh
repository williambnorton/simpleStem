#!/bin/bash
# performer_boot.sh — LaunchAgent entry point for the Performer MacBook.
#
# performer.sh start is manual, and nothing starts the server again after a
# reboot or login (the Librarian has had this since 2026-07). This script runs at login (via
# com.simplestem.performer.plist), WAITS for Google Drive to mount the data
# folder, then runs performer.sh start. If the portal already answers on
# :3000 it does nothing, so it never restarts a server that is up.
#
# Install (on the Performer):
#   cp ~/simpleStem-code/com.simplestem.performer.plist ~/Library/LaunchAgents/
#   launchctl load ~/Library/LaunchAgents/com.simplestem.performer.plist
# Log: /tmp/simplestem-performer-boot.log

DATA="$HOME/ClaudeDrive/simpleStem"
LOG="/tmp/simplestem-performer-boot.log"

{
  echo "$(date) performer_boot: checking :3000"
  if curl -s -m 3 http://localhost:3000/api/version >/dev/null 2>&1; then
    echo "$(date) performer_boot: portal already up - nothing to do"
    exit 0
  fi
  for i in $(seq 1 60); do
    if [ -d "$DATA" ] && ls "$DATA" >/dev/null 2>&1; then
      echo "$(date) performer_boot: Drive up after ${i}0s - starting Performer"
      cd "$HOME/simpleStem-code" && bash ./performer.sh start
      echo "$(date) performer_boot: done"
      exit 0
    fi
    sleep 10
  done
  echo "$(date) performer_boot: Drive never mounted after 10 min - starting anyway from cache"
  cd "$HOME/simpleStem-code" && bash ./performer.sh start
  exit 0
} >> "$LOG" 2>&1
