#!/usr/bin/env bash
# Grade a bot directory (default: this repository's worktree) on the kit's dev window and print the
# headline lines plus the bot's own per-door stderr summary.
#   tools/grade.sh [bot-dir] [extra grade-local flags...]
set -euo pipefail
NODE=${NODE:-$HOME/workspace/tools/node22/bin/node}
KIT=${KIT:-$HOME/workspace/makefun/pumpdec15-kit/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815-kit}
BOT=${1:-$(cd "$(dirname "$0")/.." && pwd)}
shift || true
SAVE=$(mktemp -d)
"$NODE" "$KIT/cli/makefun.mjs" grade-local --kit "$KIT" --bot "$BOT" --driver process --worktree --save "$SAVE" "$@" 2>&1 \
  | grep -E '^(status|net PnL|top coins|trading|fees|guardrails|stress|L1)' || true
grep -E '^(SUM|END)' "$SAVE/stderr.txt" || true
echo "saved $SAVE"
