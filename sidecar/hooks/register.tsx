import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Sidecar } from '../types'

type Engine = EngineInterface

// Whether the draft starts with the prefix: drives the band above the prompt.
const isOn = atom({ plugin: 'sidecar', key: 'isOn' } as const, false)
// The sidecar pane this session would send to, or null when one would open.
const target = atom({ plugin: 'sidecar', key: 'target' } as const, null)

// tmux pane options that mark a pane as this mod's, and which pane owns it.
const OF = '@claude_sidecar_of'
const INBOX = '@claude_sidecar_inbox'
const MIN_COLS = 40
const MIN_ROWS = 12

type Options = {
  model: string
  effort: string
  prefix: string
  split: 'right' | 'below'
  size: number
  focus: boolean
  claudeCommand: string
}

type Role =
  | { kind: 'off' }
  | { kind: 'main'; pane: string; cwd: string }
  | { kind: 'sidecar'; inbox: string }

// Set by register and session.start; a reload starts them over.
let opts: Options = {
  model: 'sonnet',
  effort: 'medium',
  prefix: '>>',
  split: 'right',
  size: 50,
  focus: false,
  claudeCommand: 'claude',
}
let role: Role = { kind: 'off' }
// The text of the prompt just sent to the sidecar, until the engine puts it back.
let restored: string | null = null

async function tmux($: Engine, args: string[]) {
  const ran = await $.process.run(['tmux', ...args], { timeoutMs: 5000 })
  if (ran.exitCode !== 0) {
    throw new Error(`tmux ${args[0]} failed: ${ran.stderr.trim() || ran.exitCode}`)
  }

  return ran.stdout.trim()
}

async function sh($: Engine, script: string, ...args: string[]) {
  const ran = await $.process.run(['/bin/sh', '-c', script, 'sh', ...args], {
    timeoutMs: 5000,
  })
  if (ran.exitCode !== 0) {
    throw new Error(ran.stderr.trim() || `exit ${ran.exitCode}`)
  }

  return ran.stdout.trim()
}

// The live sidecar pane that belongs to `main`, anywhere on the tmux server.
async function findSidecar($: Engine, main: string): Promise<Sidecar | null> {
  const out = await tmux($, [
    'list-panes',
    '-a',
    '-F',
    `#{pane_id}\t#{${OF}}\t#{${INBOX}}\t#{pane_dead}`,
  ])
  for (const line of out.split('\n')) {
    const [pane, of, inbox, dead] = line.split('\t')
    if (!pane || of !== main || !inbox) {
      continue
    }
    if (dead === '1') {
      await tmux($, ['kill-pane', '-t', pane]).catch(() => undefined)
      await sh($, 'rm -rf "$1"', inbox).catch(() => undefined)
      continue
    }

    return { pane, inbox }
  }

  return null
}

async function refreshTarget($: Engine) {
  if (role.kind !== 'main') {
    return
  }
  const car = await findSidecar($, role.pane).catch(() => null)
  await update($, target, () => car?.pane ?? null)
}

// Whether the draft is sidecar text: in tmux and starting with the prefix.
function isSidecarText(text: string) {
  return role.kind === 'main' && text.startsWith(opts.prefix || '>>')
}

// Keep the band in step with the draft; look up the pane when the mode begins.
async function follow($: Engine, text: string) {
  const isMode = isSidecarText(text)
  if ((await read($, isOn)) !== isMode) {
    await update($, isOn, () => isMode)
    if (isMode) {
      void refreshTarget($)
    }
  }

  return isMode
}

async function openSidecar($: Engine, main: string, cwd: string): Promise<Sidecar> {
  const isRight = opts.split !== 'below'
  const [cols = 0, rows = 0] = (
    await tmux($, ['display-message', '-p', '-t', main, '#{pane_width} #{pane_height}'])
  )
    .split(' ')
    .map(Number)
  if (isRight && cols < MIN_COLS * 2) {
    throw new Error(`this pane is ${cols} columns wide; a split needs ${MIN_COLS * 2}`)
  }
  if (!isRight && rows < MIN_ROWS * 2) {
    throw new Error(`this pane is ${rows} rows tall; a split needs ${MIN_ROWS * 2}`)
  }

  const env = await $.process.hookEnv()
  const data = env.CLAUDE_PLUGIN_DATA
  if (!data) {
    throw new Error('no plugin data folder')
  }
  const stamp = `${await $.clock.now()}-${Math.random().toString(36).slice(2, 8)}`
  const inbox = `${data}/inbox/${main.replace('%', '')}-${stamp}`
  await sh($, 'mkdir -p "$1"', inbox)

  const claude = await sh($, 'command -v "$1"', opts.claudeCommand || 'claude').catch(
    () => {
      throw new Error(`cannot find "${opts.claudeCommand}" on PATH`)
    },
  )
  const path = (await $.env.get('PATH')) ?? ''
  const size = Math.min(90, Math.max(10, Math.round(opts.size || 50)))

  const pane = await tmux($, [
    'split-window',
    isRight ? '-h' : '-v',
    '-l',
    `${size}%`,
    '-t',
    main,
    '-c',
    cwd,
    '-d',
    '-P',
    '-F',
    '#{pane_id}',
    '-e',
    `CLAUDE_SIDECAR_INBOX=${inbox}`,
    '-e',
    `CLAUDE_SIDECAR_OF=${main}`,
    '-e',
    `PATH=${path}`,
    claude,
    '--model',
    opts.model || 'sonnet',
    '--effort',
    opts.effort || 'medium',
    // A mod still in the session's mods folder loads in the sidecar by its folder;
    // an installed one loads there by itself, and twice if named again.
    ...($.plugin.root.includes('/.claude/dev-mods/') ? ['--plugin-dir', $.plugin.root] : []),
  ])
  await tmux($, ['set-option', '-p', '-t', pane, OF, main])
  await tmux($, ['set-option', '-p', '-t', pane, INBOX, inbox])

  return { pane, inbox }
}

// ---- Hiding and showing: a hidden sidecar waits, still running, in a background tmux session. ----

const PARK = '_claude_sidecars'

async function windowOf($: Engine, pane: string) {
  return tmux($, ['display-message', '-p', '-t', pane, '#{window_id}'])
}

async function isBeside($: Engine, main: string, car: Sidecar) {
  return (await windowOf($, main)) === (await windowOf($, car.pane))
}

async function hideSidecar($: Engine, car: Sidecar) {
  const hasPark = (await $.process.run(['tmux', 'has-session', '-t', `=${PARK}`], { timeoutMs: 5000 })).exitCode === 0
  // A new session starts with a shell window of its own; it goes once the sidecar is in.
  const spare = hasPark ? '' : await tmux($, ['new-session', '-d', '-s', PARK, '-P', '-F', '#{window_id}'])
  await tmux($, ['break-pane', '-d', '-s', car.pane, '-t', `=${PARK}:`])
  if (spare) {
    await tmux($, ['kill-window', '-t', spare]).catch(() => undefined)
  }
}

async function showSidecar($: Engine, car: Sidecar, main: string) {
  const size = Math.min(90, Math.max(10, Math.round(opts.size || 50)))
  await tmux($, ['join-pane', '-d', opts.split === 'below' ? '-v' : '-h', '-l', `${size}%`, '-s', car.pane, '-t', main])
}

// /sidecar hide | show | toggle, answered in words.
async function toggleSidecar($: Engine, want: 'hide' | 'show' | 'toggle') {
  if (role.kind !== 'main') {
    return role.kind === 'sidecar' ? 'This is the sidecar: run /sidecar in the main session.' : 'Sidecar needs tmux.'
  }
  const car = await findSidecar($, role.pane)
  if (!car) {
    return 'No sidecar yet: start a prompt with >> to open one.'
  }
  const beside = await isBeside($, role.pane, car)
  if (want === 'hide' || (want === 'toggle' && beside)) {
    if (!beside) return `Sidecar ${car.pane} is already hidden.`
    await hideSidecar($, car)
    return `Sidecar ${car.pane} hidden; it keeps running. /sidecar show, or the next >> prompt, brings it back.`
  }
  if (beside) return `Sidecar ${car.pane} is already showing.`
  await showSidecar($, car, role.pane)
  return `Sidecar ${car.pane} is back.`
}

// Hand a message to the sidecar's mod through its inbox folder: written aside,
// then moved in whole. Moves and removals go through `mv` and `rm`, since
// $.fs.rename and $.fs.remove arrived in Claude Code 2.1.333 and older
// sessions lack them.
async function deliver($: Engine, inbox: string, text: string) {
  const name = `${await $.clock.now()}-${Math.random().toString(36).slice(2, 8)}`
  await $.fs.write(`${inbox}/${name}.tmp`, text)
  await sh($, 'mv -f -- "$1" "$2"', `${inbox}/${name}.tmp`, `${inbox}/${name}.msg`)

  return `${inbox}/${name}.msg`
}

async function send($: Engine, text: string) {
  if (role.kind !== 'main') {
    throw new Error('not in tmux')
  }
  const existing = await findSidecar($, role.pane)
  // A hidden sidecar comes back beside this pane to answer.
  if (existing && !(await isBeside($, role.pane, existing))) {
    await showSidecar($, existing, role.pane)
  }
  const car = existing ?? (await openSidecar($, role.pane, role.cwd))
  const file = await deliver($, car.inbox, text)
  await update($, target, () => car.pane)
  if (opts.focus) {
    await tmux($, ['select-pane', '-t', car.pane]).catch(() => undefined)
  }
  // A new session needs a few seconds to start; say so if it never takes the message.
  $.clock.after(existing ? 10_000 : 30_000, async () => {
    if (await $.fs.exists(file)) {
      $.ui.toast(`Sidecar ${car.pane} has not picked up the message yet`)
    }
  })

  return { pane: car.pane, isNew: !existing }
}

// ---- The sidecar session: take messages from the inbox and submit them. ----

let isPolling = false
async function poll($: Engine, inbox: string) {
  if (isPolling) {
    return
  }
  isPolling = true
  try {
    const entries = await $.fs.list(inbox).catch(() => [])
    const names = entries
      .map(entry => entry.name)
      .filter(name => name.endsWith('.msg'))
      .sort()
    for (const name of names) {
      const claimed = `${inbox}/${name}.taken`
      // Moving it claims it: a second copy of this mod finds it gone and moves on.
      const claim = await $.process.run(['mv', '--', `${inbox}/${name}`, claimed], { timeoutMs: 5000 })
      if (claim.exitCode !== 0) {
        continue
      }
      const text = await $.fs.read(claimed)
      await $.process.run(['rm', '-f', '--', claimed], { timeoutMs: 5000 }).catch(() => undefined)
      if (typeof text === 'string' && text.trim()) {
        await $.prompt.submit({ text, asUser: true })
      }
    }
  } finally {
    isPolling = false
  }
}

export const register: Register = (on, options) => {
  opts = { ...opts, ...(options as Partial<Options>) }
  const prefix = opts.prefix || '>>'
  role = { kind: 'off' }

  on('session.start', async ($, e, next) => {
    const inbox = await $.env.get('CLAUDE_SIDECAR_INBOX')
    const pane = await $.env.get('TMUX_PANE')
    const isTmux = Boolean(pane && (await $.env.get('TMUX')))
    if (inbox) {
      role = { kind: 'sidecar', inbox }
      $.clock.every(400, () => poll($, inbox))
    } else if (isTmux && pane && e.isInteractive) {
      role = { kind: 'main', pane, cwd: e.cwd }
      await $.command.register({
        name: 'sidecar',
        description: 'Sidecar: hide, show or toggle the side pane (it keeps running while hidden)',
      })
    } else {
      role = { kind: 'off' }
    }
    // isOn is left as it stands: a reload (a settings change) keeps the mode.

    return next(e)
  })

  on('command.run', { command: 'sidecar' }, async ($, e) => {
    const arg = (e.args ?? '').trim() || 'toggle'
    if (arg !== 'hide' && arg !== 'show' && arg !== 'toggle') {
      return { text: 'Usage: /sidecar hide | show | toggle' }
    }

    return { text: await toggleSidecar($, arg).catch((error: unknown) => `Sidecar: ${(error as Error).message}`) }
  })

  on('session.end', async ($, e, next) => {
    if (role.kind === 'sidecar' && e.reason !== 'clear') {
      await sh($, 'rm -rf "$1"', role.inbox).catch(() => undefined)
    }

    return next(e)
  })

  // ---- The main session: the prompt box. ----
  // The prefix stays in the draft as ordinary text, as `!` does: the box is in
  // sidecar mode exactly while it starts with the prefix, and backspace undoes it.

  on('prompt.edit', async ($, e, next) => {
    const edited = await next(e)
    if (!(await follow($, edited.text))) {
      return edited
    }
    const hint =
      edited.text === prefix
        ? [
            {
              start: prefix.length,
              end: prefix.length,
              virtualText: ` message for the sidecar (${opts.model} · ${opts.effort})`,
              dimColor: true,
            },
          ]
        : []

    return {
      ...edited,
      decorations: [
        ...(edited.decorations ?? []),
        { start: 0, end: prefix.length, color: 'magenta', bold: true },
        ...hint,
      ],
    }
  })

  on('prompt.change', async ($, e, next) => {
    // The engine puts a stopped prompt back in the box; after a send, empty it.
    if (restored !== null && e.origin.kind === 'engine' && e.text.length > 0) {
      const isOurs = e.text === restored
      restored = null
      if (isOurs) {
        void $.prompt.fill({ text: '' })
        await follow($, '')

        return next(e)
      }
    }
    await follow($, e.text)

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind !== 'composer' || e.isMeta || e.command) {
      return next(e)
    }
    if (e.text.startsWith(`\\${prefix}`)) {
      // An escaped prefix goes to this session, without the backslash.
      return next({ ...e, text: e.text.slice(1) })
    }
    if (!e.text.startsWith(prefix)) {
      return next(e)
    }
    if (role.kind !== 'main') {
      if (role.kind === 'off') {
        $.ui.toast('Sidecar needs tmux: sent to this session instead')
      }

      return next(e)
    }
    // Every refusal below puts the text back in the box, prefix and all.
    if (e.attachments?.length) {
      return { drop: 'Sidecar: images and attachments cannot be sent to the sidecar yet' }
    }
    const text = e.text.slice(prefix.length).trimStart()
    if (!text.trim()) {
      return { drop: 'Sidecar: nothing to send' }
    }
    try {
      const { pane, isNew } = await send($, text)
      restored = e.text
      $.clock.after(3000, () => {
        restored = null
      })

      return { drop: `⇢ sent to sidecar ${pane}${isNew ? ' (new pane)' : ''}` }
    } catch (error) {
      return { drop: `Sidecar: ${(error as Error).message}. Nothing was sent.` }
    }
  }).catch(($, e, next) =>
    next.called ? next(e) : { drop: 'Sidecar failed; the message was not sent anywhere' },
  )

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (role.kind !== 'main' || !(await read($, isOn))) {
      return next(e)
    }
    const { Box, Text } = $.ui.resolve(e)
    const pane = await read($, target)

    return (
      <Box>
        <Text color="magenta" bold>
          ⇢ sidecar
        </Text>
        <Text dimColor>
          {' '}
          · {opts.model} · {opts.effort} · {pane ? `pane ${pane}` : 'opens a new pane'}
        </Text>
      </Box>
    )
  })
}
