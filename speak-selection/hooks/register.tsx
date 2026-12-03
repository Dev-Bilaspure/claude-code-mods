import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

const isSpeaking = atom({ plugin: 'speak-selection', key: 'isSpeaking' } as const, false)

// The running `say`, so a second press can stop it. Starts over on reload.
let speaking: AsyncGenerator<unknown, unknown> | undefined
// Counts /speak starts, so a finished run can tell whether it is still the latest.
let runs = 0

// Claude Code's own selection first (fullscreen mode; it survives the
// highlight clearing on a key press). Under tmux with `mouse on`, tmux takes
// the drag and copies it to its paste buffer on release, so fall back to that,
// then to the macOS clipboard.
async function selectedText($: EngineInterface): Promise<string | undefined> {
  const own = (await $.ui.selection())?.text.trim()
  if (own) return own

  for (const argv of [['tmux', 'show-buffer'], ['/usr/bin/pbpaste']]) {
    try {
      const { exitCode, stdout } = await $.process.run(argv, { timeoutMs: 5000 })
      const text = stdout.trim()
      if (exitCode === 0 && text) return text
    } catch {
      // not in tmux, or the tool is missing: try the next source
    }
  }

  return undefined
}

// Kokoro-82M through mlx-audio, run fresh each time (nothing stays running),
// from the person's ~/.local/bin, where `uv tool install mlx-audio` puts it.
// Offline mode stops any network calls once the model is downloaded.
async function kokoro($: EngineInterface): Promise<string> {
  return `${(await $.env.get('HOME')) ?? ''}/.local/bin/mlx_audio.tts.generate`
}
const KOKORO_ARGS = ['--model', 'mlx-community/Kokoro-82M-bf16', '--voice', 'af_heart', '--play']
// mlx-audio writes a WAV per line into its working folder; keep them out of the repo.
const SCRATCH = '/tmp/speak-selection'

// Runs one speaker to its end; true when it exited cleanly.
async function play(
  $: EngineInterface,
  argv: string[],
  text: string,
  env?: Record<string, string>,
): Promise<boolean> {
  const child = $.process.spawn({ argv, input: text, cwd: SCRATCH, env })
  speaking = child
  try {
    for await (const _ of child) {
      // drain output; the loop keeps the child alive
    }
    const { code } = await child.result

    return code === 0
  } catch {
    return false // stopped, or it failed to start
  }
}

// Starts or stops speaking; returns a line describing what happened.
async function toggle($: EngineInterface): Promise<string> {
  if (speaking) {
    void speaking.return(undefined)
    speaking = undefined
    await update($, isSpeaking, () => false)

    return 'Stopped speaking.'
  }

  const text = await selectedText($)
  if (!text) {
    return 'Nothing selected. Drag over text with the mouse first.'
  }

  await $.process.run(['/bin/mkdir', '-p', SCRATCH])
  await update($, isSpeaking, () => true)
  const mine = ++runs
  void (async () => {
    const ok = await play($, [await kokoro($), ...KOKORO_ARGS], text, { HF_HUB_OFFLINE: '1' })
    // Kokoro missing or broken, and not stopped by the person: fall back to say.
    if (!ok && runs === mine && speaking) await play($, ['/usr/bin/say'], text)
    // Only the latest run clears the state; a stop then a new /speak starts another.
    if (runs === mine) {
      speaking = undefined
      await update($, isSpeaking, () => false)
    }
  })()

  return `Speaking ${text.length} characters with Kokoro (starts in a few seconds)…`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await update($, isSpeaking, () => false)
    await $.command.register({
      name: 'speak',
      description: 'Read the selected text aloud (run again to stop)',
    })

    return next(e)
  })

  on('command.run', { command: 'speak' }, async $ => ({
    text: await toggle($),
    isTextDisplayOnly: true,
  }))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) {
      return next(e)
    }

    const { Box, Button } = $.ui.resolve(e)
    const active = await read($, isSpeaking)

    return (
      <Box>
        <Button
          key="speak"
          plain
          dimColor={!active}
          label={active ? '⏹ Stop speaking' : '🔊 Speak selection'}
          onPress={async () => {
            const line = await toggle($)
            if (line.startsWith('Nothing')) $.ui.toast(line)
          }}
        />
      </Box>
    )
  })
}
