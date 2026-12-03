# Claude Code mods

Three mods for [Claude Code](https://claude.com/claude-code), the terminal client.

| Mod | What it does | Needs |
|---|---|---|
| **sidecar** | Start a prompt with `>>` to send it to a second, cheaper Claude in a tmux split beside your session. Later `>>` prompts reuse that pane; `/sidecar hide` parks it in the background without stopping it. | tmux |
| **reader** | Calmer long replies: a reading width, distinct heading levels, code between thin rules (with its file, folding and diff colours), mermaid diagrams drawn as text, tables that wrap, callouts, the current section beside the prompt, `/reader outline` and `/reader open` (browser view). | nothing; nvim or your `$EDITOR` to open files from code blocks |
| **speak-selection** | Reads the text you selected in the transcript aloud: click 🔊 above the prompt, or run `/speak`. | macOS; [mlx-audio](https://github.com/Blaizzy/mlx-audio) with Kokoro for the better voice, otherwise the built-in `say` |

All three run locally: no network calls and no extra model tokens, except the sidecar, which is a second Claude session you start on purpose.

## Install

```sh
git clone <this repo> ~/.claude/local-mods
~/.claude/local-mods/install.sh
```

Then run `/reload-plugins` in any Claude Code session that is already open. New sessions pick the mods up on their own.

To install only some: `./install.sh reader sidecar`.

Claude Code reads the mods straight from this folder, so updating is `git pull` followed by `/reload-plugins`.

> The marketplace is named `local-mods`. If you already have a marketplace by that name, rename this one in `.claude-plugin/marketplace.json` and in `install.sh` before installing.

## Settings

Every mod's options are in Claude Code's `/config`:

- **sidecar:** model (default `sonnet`), effort (default `medium`), the prefix (`>>`), where the pane opens (right or below) and its size, whether focus moves to it, and the command that starts Claude.
- **reader:** reading width (default 100 columns, `0` for full width), heading styles on or off, code rules on or off, the line count at which code folds (default 25), the command that opens a file from a code block, and an opt-in instruction asking Claude to name files on code blocks (costs a few tokens per request).

## Using them

**sidecar**

- Type `>>` at the start of a prompt: it turns magenta and a strip shows where it will go. Backspace removes it like any text.
- Enter sends the prompt to the side pane, opening it the first time.
- `\>>` sends a literal `>>` to your main session.
- `/sidecar hide`, `/sidecar show`, or `/sidecar` alone to toggle. A `>>` prompt brings a hidden sidecar back.
- Optional tmux key, for your `~/.tmux.conf`:
  ```
  bind > run-shell "~/.claude/local-mods/sidecar/bin/sidecar-toggle.sh '#{pane_id}'"
  ```

**reader**

- `/reader outline` opens a side panel of the reply's sections; click one to jump to it.
- `/reader open` opens the reply as a local web page.
- Click a file name on a code block's top rule to open it at that line.

**speak-selection**

- Select text in the transcript, then click 🔊 Speak selection or run `/speak`. Run it again to stop.

## Uninstall

```sh
claude plugin uninstall reader@local-mods      # and sidecar, speak-selection
claude plugin marketplace remove local-mods
```

## Development

Each mod is a folder with `.claude-plugin/plugin.json`, `hooks/hooks.json` and a hooks module in `hooks/`. Check one with `claude plugin validate <folder>`; reader's tests run with `claude plugin test reader`.

## License

Apache 2.0, see [LICENSE](LICENSE).
