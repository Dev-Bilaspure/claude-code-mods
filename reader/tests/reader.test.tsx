import { expect, test } from 'claude-code/testing'

const LONG = ['```go', ...Array.from({ length: 40 }, (_, i) => `step${i}()`), '```'].join('\n')

const reply = (text: string) =>
  ({
    plugin: 'reader',
    surface: 'terminal',
    component: 'AssistantMessage',
    requestId: 'm1',
    props: { text, isFirstOfReply: true },
    viewport: { columns: 160, rows: 40 },
  }) as const

const ENV: Record<string, string> = { TMUX: '/tmp/tmux-1/default', TMUX_PANE: '%3', HOME: '/home/me', PATH: '/usr/bin' }

test('a long code block folds, and its button unfolds and folds it again', async ($, on) => {
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', (_, e) => ({ value: ENV[e.name] }))

  const ui = await $.ui.mount(reply(LONG))
  const folded = await ui.find({ type: 'Button', key: 'fold-m1-0' })
  expect(folded?.text).toContain('25 more lines')

  await ui.press({ key: 'fold-m1-0' })
  expect((await ui.find({ type: 'Button', key: 'fold-m1-0' }))?.text).toContain('fold')
  expect((await ui.find({ type: 'Code' }))?.props.source).toContain('step39()')

  await ui.press({ key: 'fold-m1-0' })
  expect((await ui.find({ type: 'Button', key: 'fold-m1-0' }))?.text).toContain('more lines')
  await ui.unmount()
})

test('a file named on a fence opens in the editor at its line, in a tmux split', async ($, on) => {
  const runs: string[][] = []
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', (_, e) => ({ value: ENV[e.name] }))
  on('fs.exists', (_, e) => ({ value: e.path === '/work/cmd/main.go' }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })

  const ui = await $.ui.mount(reply('```go cmd/main.go:12\nfunc main() {}\n```'))
  const link = await ui.find({ key: 'c0-file' })
  expect(link?.text).toContain('cmd/main.go:12')

  await ui.press({ key: 'c0-file', link: { href: 'file:///work/cmd/main.go' } })
  const argv = runs.at(-1) ?? []
  expect(argv.slice(0, 2)).toEqual(['tmux', 'split-window'])
  expect(argv.slice(-4)).toEqual(['exec $0 "+$1" "$2"', 'nvim', '12', '/work/cmd/main.go'])
  await ui.unmount()
})

test('a file that does not exist is named but not linked', async ($, on) => {
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', (_, e) => ({ value: ENV[e.name] }))
  on('fs.exists', () => ({ value: false }))

  const ui = await $.ui.mount(reply('```go cmd/gone.go\nfunc main() {}\n```'))
  expect(await ui.find({ key: 'c0-file' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /cmd\/gone\.go/ }))?.text).toBe('cmd/gone.go')
  await ui.unmount()
})

test('a diff without hunk headers is drawn as a diff', async ($, on) => {
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', (_, e) => ({ value: ENV[e.name] }))

  const ui = await $.ui.mount(reply('```diff\n-a\n+b\n same\n```'))
  const code = await ui.find({ type: 'Code' })
  expect(code?.props.format).toBe('diff')
  expect(String(code?.props.source).split('\n')[0]).toBe('@@ -1,2 +1,2 @@')
  await ui.unmount()
})

const LONG_REPLY = [
  '# Title',
  'Intro.',
  '## First',
  'One.',
  '### Detail',
  'More.',
  '## Second',
  '```mermaid',
  'flowchart LR',
  '  A[Client] --> B[Server]',
  '```',
].join('\n')

const PANE = {
  plugin: 'reader',
  surface: 'terminal',
  component: 'Pane',
  requestId: 'reader-outline',
  props: { title: 'Outline', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

test('a mermaid block in a reply is drawn as a diagram', async ($, on) => {
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', (_, e) => ({ value: ENV[e.name] }))

  const ui = await $.ui.mount(reply(LONG_REPLY))
  const code = await ui.find({ type: 'Code' })
  expect(String(code?.props.source)).toContain('│ Client  ├')
  expect(String(code?.props.source)).toContain('▶│ Server  │')
  await ui.unmount()
})

test('the outline lists the sections and a click asks to scroll to the heading', async ($, on) => {
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', (_, e) => ({ value: ENV[e.name] }))
  on('ui.status', () => ({ value: undefined }))

  const message = await $.ui.mount(reply(LONG_REPLY))
  const outline = await $.ui.mount(PANE)
  const buttons = await outline.findAll({ type: 'Button' })
  expect(buttons.map(b => b.text.trim())).toEqual(['First', 'Detail', 'Second', '↗ open in browser'])

  // The kit has no transcript to scroll: the press reaches $.ui.scroll and stops there.
  const pressed = await outline.press({ key: 'go-m1-6' }).catch((error: unknown) => String(error))
  expect(String(pressed)).toContain('ui.scroll')
  await outline.unmount()
  await message.unmount()
})

test('/reader open writes the reply as a page and opens it', async ($, on) => {
  const runs: string[][] = []
  const writes: { path: string; text: string }[] = []
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', (_, e) => ({ value: ENV[e.name] }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/data' } }))
  on('fs.write', (_, e) => {
    writes.push({ path: e.path, text: e.text })
    return { value: undefined }
  })
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    return { value: { exitCode: 0, stdout: e.argv[0] === 'uname' ? 'Darwin\n' : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('command.register', () => ({ value: { command: 'reader' } }))
  on('command.run', () => ({ text: '' }))
  on('ui.status', () => ({ value: undefined }))

  const message = await $.ui.mount(reply(LONG_REPLY))
  // Typed out in full: what the person's /reader open hands the command.
  const result = await $.command.run({
    command: 'reader',
    args: 'open',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 160, rows: 40 },
  } as unknown as Parameters<typeof $.command.run>[0])
  expect(result.text).toContain('Opened')
  expect(writes[0]?.path).toBe('/data/view/m1.html')
  expect(writes[0]?.text).toContain('<h2 id="first">First</h2>')
  expect(writes[0]?.text).toContain('href="#second"')
  expect(runs.at(-1)).toEqual(['open', '/data/view/m1.html'])
  await message.unmount()
})

const COMPOSE = { model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: [], outputStyle: null, traits: [] } as const

test('the name-files sentence is added only when switched on', async ($, on) => {
  on('prompt.compose', () => ({ sections: [] }))
  const off = await $.prompt.compose(COMPOSE)
  expect(off.sections.some(s => s.id === 'reader-name-files')).toBe(false)
})

test('the name-files sentence is there when switched on', { options: { nameFiles: true } }, async ($, on) => {
  on('prompt.compose', () => ({ sections: [] }))
  const composed = await $.prompt.compose(COMPOSE)
  expect(composed.sections.find(s => s.id === 'reader-name-files')?.scope).toBe('session')
})

test('code keeps its blank lines and shows tabs as four spaces', async ($, on) => {
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', (_, e) => ({ value: ENV[e.name] }))

  const ui = await $.ui.mount(reply('```go\npackage main\n\nfunc main() {\n\treturn\n}\n```'))
  const source = String((await ui.find({ type: 'Code' }))?.props.source)
  expect(source.split('\n')).toEqual(['package main', ' ', 'func main() {', '    return', '}'])
  await ui.unmount()
})

test('a table wider than the reading width wraps its cells inside a full frame, formatting kept', async ($, on) => {
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', (_, e) => ({ value: ENV[e.name] }))
  const long = 'a fairly long cell with `go handle(conn)` and **bold words** that cannot fit on one line here'
  const text = `| Feature | Where to see it |\n|---|---|\n| Reading width | ${long} |\n| Diffs | short |`

  const ui = await $.ui.mount({ ...reply(text), viewport: { columns: 62, rows: 40 } })
  const rules = (await ui.findAll({ type: 'Text' })).map(t => t.text).filter(t => /^[┌├└]/.test(t))
  expect(rules[0]?.startsWith('┌')).toBe(true)
  expect(rules.at(-1)?.startsWith('└')).toBe(true)
  expect(new Set(rules.map(l => l.length)).size).toBe(1)
  expect((rules[0] ?? '').length).toBeLessThanOrEqual(60)
  // The header is plain, as the engine draws its own.
  const header = (await ui.findAll({ type: 'Text' })).find(t => t.text.includes('Feature'))
  expect(header?.props.bold).toBeFalsy()
  // Cell lines go to Markdown with their marks whole.
  const cells = (await ui.findAll({ type: 'Markdown' })).map(m => String(m.props.text))
  expect(cells.some(c => c.includes('`go handle(conn)`'))).toBe(true)
  expect(cells.some(c => c.includes('**bold**'))).toBe(true)
  expect(cells.every(c => (c.match(/`/g) ?? []).length % 2 === 0)).toBe(true)
  await ui.unmount()
})

test('a table that fits is left to the engine', async ($, on) => {
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', (_, e) => ({ value: ENV[e.name] }))

  const ui = await $.ui.mount(reply('| a | b |\n|---|---|\n| 1 | 2 |'))
  expect((await ui.find({ type: 'Markdown' }))?.props.text).toContain('| a | b |')
  await ui.unmount()
})

test('--- after a blank line is a rule; ### is in the accent colour', async ($, on) => {
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', (_, e) => ({ value: ENV[e.name] }))

  const ui = await $.ui.mount(reply('Text.\n\n---\n\n### Detail'))
  expect((await ui.find({ type: 'Text', text: /^╌+$/ }))?.text.length).toBe(100)
  expect((await ui.find({ type: 'Text', text: 'Detail' }))?.props.color).toBe('claude')
  await ui.unmount()
})

test('a long path on a code rule is shortened, and the click still opens the full path', async ($, on) => {
  const runs: string[][] = []
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', (_, e) => ({ value: ENV[e.name] }))
  on('fs.exists', () => ({ value: true }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const far = '/private/tmp/some/very/deep/scratch/folder/goroutines/main.go'

  const ui = await $.ui.mount(reply(`\`\`\`go ${far}:7\nfunc main() {}\n\`\`\``))
  expect((await ui.find({ key: 'c0-file' }))?.text).toContain('…/goroutines/main.go:7')
  await ui.press({ key: 'c0-file', link: { href: `file://${far}` } })
  expect(runs.at(-1)?.at(-1)).toBe(far)
  await ui.unmount()
})

test('a diff with wrong hunk counts is recounted, so it still draws as a diff', async ($, on) => {
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', (_, e) => ({ value: ENV[e.name] }))
  const wrong = ['--- a/s.go', '+++ b/s.go', '@@ -40,3 +40,4 @@ func main() {', ' a := 1', '+b := 2', ' c := 3'].join('\n')

  const ui = await $.ui.mount(reply(`\`\`\`diff\n${wrong}\n\`\`\``))
  const source = String((await ui.find({ type: 'Code' }))?.props.source)
  expect(source.split('\n')[0]).toBe('@@ -40,2 +40,3 @@ func main() {')
  expect(source).not.toContain('+++ b/s.go')
  await ui.unmount()
})

test('a table with wide characters keeps every frame line the same width on screen', async ($, on) => {
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', (_, e) => ({ value: ENV[e.name] }))
  const text = [
    '| Language | Greeting | Notes |',
    '|---|---|---|',
    '| Japanese | こんにちは | Each of these characters takes two cells in a terminal, which tests the frame |',
    '| Korean | 안녕하세요 | plus a rocket 🚀 at the end of this deliberately long note |',
  ].join('\n')

  const ui = await $.ui.mount({ ...reply(text), viewport: { columns: 72, rows: 40 } })
  const rules = (await ui.findAll({ type: 'Text' })).map(t => t.text).filter(t => /^[┌├└]/.test(t))
  const heads = (await ui.findAll({ type: 'Text' })).map(t => t.text).filter(t => t.includes('Greeting'))
  const width = (s: string) => [...s].reduce((n, ch) => n + (/[぀-ヿ가-힣一-鿿]|\u{1F680}/u.test(ch) ? 2 : 1), 0)
  expect(new Set([...rules, ...heads].map(width)).size).toBe(1)
  // The greeting column is wide enough for こんにちは on one line.
  const cells = (await ui.findAll({ type: 'Markdown' })).map(m => String(m.props.text))
  expect(cells).toContain('こんにちは')
  await ui.unmount()
})

test('a fence indented in a list has its content dedented', async ($, on) => {
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', (_, e) => ({ value: ENV[e.name] }))

  const ui = await $.ui.mount(reply('- Run this:\n  ```bash\n  go test ./...\n  ```'))
  expect(String((await ui.find({ type: 'Code' }))?.props.source)).toBe('go test ./...')
  await ui.unmount()
})

test('a sequence diagram draws alt and end as dividers, and keeps lifelines whole', async ($, on) => {
  on('session.cwd', () => ({ value: '/work' }))
  on('env.get', (_, e) => ({ value: ENV[e.name] }))
  const diagram = ['sequenceDiagram', 'A->>B: hi', 'Note over B: think', 'alt ok', 'B-->>A: yes', 'end'].join('\n')

  const ui = await $.ui.mount(reply(`\`\`\`mermaid\n${diagram}\n\`\`\``))
  const lines = String((await ui.find({ type: 'Code' }))?.props.source).split('\n')
  expect(lines.some(l => l.startsWith('╌ alt ok ╌'))).toBe(true)
  expect(lines.some(l => /^╌+$/.test(l))).toBe(true)
  expect(lines.find(l => l.includes('‹think›'))).toMatch(/^   │ +│ ‹think›$/)
  await ui.unmount()
})
