#!/bin/bash
LOG="$HOME/Downloads/Lalal.ai/_lalal_app_action.log"
HERE="$(cd "$(dirname "$0")" && pwd)"
STEMS=("Vocal & Instrumental" "Drums" "Bass" "Guitars" "Piano" "Synthesizer" "Strings" "Wind" "Electric Guitar" "Acoustic Guitar")
MODE=dry
mkdir -p "$(dirname "$LOG")"
for d in "$@"; do
  [ -d "$d" ] || d="$(dirname "$d")"
  song="$(basename "$d")"
  src="$HOME/.bt-cache/SONG_SOURCES/${song}_SOURCE.m4a"
  [ -f "$src" ] || src="$(find "$d" -maxdepth 1 -name '*SOURCE*.m4a' ! -name '._*' | head -1)"
  if [ -z "$src" ] || [ ! -f "$src" ]; then
    printf '%s  no SOURCE m4a for %s\n' "$(date '+%F %T')" "$d" >> "$LOG"
    continue
  fi
  /usr/bin/osascript "$HERE/lalal_app_submit.applescript" "$src" "$MODE" "$LOG" "${STEMS[@]}" >> "$LOG" 2>&1
done
