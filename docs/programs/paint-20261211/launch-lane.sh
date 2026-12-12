#!/bin/bash
# launch-lane.sh <LANE> — create the lane worktree from the integration branch (if missing) and open it
# as an interactive Opus 5.5 medium session in a named tab of the Rex session "agents-paint".
set -euo pipefail
LANE="$1"
REPO=/Users/emilionunezgarcia/Job-Bored
INT=$REPO/.claude/worktrees/paint-integration
WT=$REPO/.claude/worktrees/paint-$LANE
PROG=$INT/docs/programs/paint-20261211
[ -d "$WT" ] || git -C "$INT" worktree add "$WT" -b "feat/paint-$LANE" feat/paint-integration
S=$HOME/.local/state/rexrun/scripts/paint-$LANE.sh
mkdir -p "$(dirname "$S")"
{
  printf '#!/bin/bash\nexport PATH=%q\ncd %q || exit 2\n' "$PATH" "$WT"
  python3 "$HOME/.agents/agent-rules/lane_env.py" --export
  printf 'export ORCHV2_PROGRAM=%q MODELS_LOCK=%q\n' "$PROG" "$PROG/models.lock.json"
  printf 'exec claude --model claude-opus-5-5 --effort medium --permission-mode auto --settings %q %q\n' '{"fastMode":true}' \
    "Read docs/programs/paint-20261211/KICKOFF-PAINT-$LANE.md and execute lane $LANE exactly as it says. Work only in this worktree, commit locally, never push. Do not end your turn to check in; keep going until the Definition of Done is met or you are genuinely blocked."
} > "$S"
chmod 700 "$S"
SID="${PAINT_REX_SESSION:-session:01a266f8-387f-7680-9e16-4161fde48c18}"  # Rex renames sessions; pin the id
[ -n "$SID" ] || { echo "no agents-paint session"; exit 2; }
rex window new -s "$SID" "PAINT $LANE · opus" -c "$WT" --keep-open --focus=false --json -- bash "$S"
