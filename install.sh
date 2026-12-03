#!/bin/sh
# Installs the mods in this repo into Claude Code, for your user.
#   ./install.sh                  all of them
#   ./install.sh reader sidecar   only these
# Safe to run again: what is already set up is left alone.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
market=local-mods
all="speak-selection sidecar reader"

command -v claude >/dev/null 2>&1 || { echo "Claude Code's CLI (claude) is not on PATH."; exit 1; }

# The marketplace is this folder itself: Claude Code reads the mods from here,
# so a `git pull` updates them (then run /reload-plugins in open sessions).
if claude plugin marketplace list 2>/dev/null | grep -q "❯ $market\$"; then
  echo "Marketplace $market is already added."
else
  claude plugin marketplace add "$here" --scope user
fi

for mod in ${*:-$all}; do
  if claude plugin list 2>/dev/null | grep -q "❯ $mod@$market\$"; then
    echo "$mod is already installed."
  else
    claude plugin install "$mod@$market" --scope user
  fi
done

echo
echo "Done. Run /reload-plugins in any Claude Code session that is already open."
