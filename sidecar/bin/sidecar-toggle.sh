#!/bin/sh
# Hide or show the Claude sidecar of a tmux pane, for a tmux key binding:
#   bind > run-shell "~/.claude/mods/sidecar/bin/sidecar-toggle.sh '#{pane_id}'"
# Run from a main Claude pane it toggles that pane's sidecar; run from a
# sidecar it hides the sidecar itself. A hidden sidecar keeps running in the
# background tmux session _claude_sidecars.
set -eu
here=${1:-${TMUX_PANE:-}}
park=_claude_sidecars
[ -n "$here" ] || { tmux display-message "sidecar: no pane given"; exit 0; }

# The pane this one is the sidecar of, if it is one.
owner=$(tmux display-message -p -t "$here" '#{@claude_sidecar_of}')
if [ -n "$owner" ]; then main=$owner; car=$here; else
  main=$here
  car=$(tmux list-panes -a -F '#{pane_id} #{@claude_sidecar_of}' | awk -v m="$main" '$2 == m { print $1; exit }')
fi
[ -n "$car" ] || { tmux display-message "sidecar: none yet; start a prompt with >> to open one"; exit 0; }

if [ "$(tmux display-message -p -t "$main" '#{window_id}')" = "$(tmux display-message -p -t "$car" '#{window_id}')" ]; then
  spare=
  tmux has-session -t "=$park" 2>/dev/null || spare=$(tmux new-session -d -s "$park" -P -F '#{window_id}')
  tmux break-pane -d -s "$car" -t "=$park:"
  [ -z "$spare" ] || tmux kill-window -t "$spare"
else
  tmux join-pane -d -h -l 50% -s "$car" -t "$main"
fi
