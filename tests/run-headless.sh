#!/bin/bash
# Runs CleanLighten in a separate headless PixInsight instance.
# Usage: tests/run-headless.sh <output file> "<options, comma separated or empty>" [dark:<dark file> ...] <frame> [<frame> ...]
# Prints the JSON summary (<output>.json), or the error (<output>.error.txt) and exits 1.
set -euo pipefail

PI="${PIXINSIGHT:-/Applications/PixInsight/PixInsight.app/Contents/MacOS/PixInsight}"
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$1"; OPTS="$2"; shift 2
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# -r arguments are separated by commas and the paths may contain spaces: link them
mkdir -p "$(dirname "$OUT")"; ln -s "$(cd "$(dirname "$OUT")" && pwd)" "$WORK/out"
ARGS="--out=$WORK/out/$(basename "$OUT")"
[ -n "$OPTS" ] && ARGS="$ARGS,$OPTS"
i=0
for f in "$@"; do
   i=$((i + 1)); prefix=""
   case "$f" in dark:*) f="${f#dark:}"; prefix="--dark=" ;; esac
   link="$WORK/$(printf 'f%05d' "$i").${f##*.}"
   ln -s "$(cd "$(dirname "$f")" && pwd)/$(basename "$f")" "$link"
   ARGS="$ARGS,$prefix$link"
done

rm -f "$OUT.json" "$OUT.error.txt"
# PixInsight leaves a stray folder in its working directory: keep it in WORK
( cd "$WORK" && "$PI" -n --automation-mode --no-startup-scripts --no-startup-check-updates --no-splash \
     -r="$HERE/../CleanLighten.js,$ARGS" --force-exit >/dev/null 2>&1 ) || true

if [ -f "$OUT.error.txt" ]; then cat "$OUT.error.txt" >&2; exit 1; fi
[ -f "$OUT.json" ] || { echo "no summary written" >&2; exit 1; }
cat "$OUT.json"
