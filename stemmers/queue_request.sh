#!/bin/zsh
# Called by the Finder service "LALAL stems" with the folders that were right-clicked.
# Spends nothing: it shows what a split would cost and files a request in STEMMERS/queue/.
ROOT="$HOME/ClaudeDrive/simpleStem"
CACHE="$HOME/.bt-cache/STEMS"
CODE="$HOME/simpleStem-code"
for f in "$@"; do
  song="${f:t}"
  if [ ! -f "$CACHE/$song/${song}_SOURCE.m4a" ] || [ ! -f "$CACHE/$song/vocals.m4a" ]; then
    osascript -e "display dialog \"No stems and source for $song in the cache, so nothing was queued.\" buttons {\"OK\"}"
    continue
  fi
  plan="$(cd "$CODE" && /usr/bin/python3 stemmers/lalal.py "$song" --root "$ROOT" --cache "$CACHE" 2>&1 | grep -i 'cost about')"
  mkdir -p "$ROOT/STEMMERS/queue"
  printf 'song: %s\nasked: %s\nplan: %s\n' "$song" "$(date '+%Y-%m-%d %H:%M %Z')" "$plan" > "$ROOT/STEMMERS/queue/$song.txt"
  osascript -e "display notification \"$plan\" with title \"LALAL stems queued: $song\""
done
