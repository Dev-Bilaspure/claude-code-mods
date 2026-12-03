import { atom, read, update } from 'claude-code'
import type { Elements, EngineInterface, Register } from 'claude-code'

import { toHtml } from './html'
import { renderMermaid } from './mermaid'
import { cut, padTo, textWidth } from './width'

// Calmer long replies in the terminal. Claude Code's own Markdown still draws
// every paragraph, list and table; this mod adds a reading width, heading levels,
// code between thin rules (with its file, folded when long, diffs in diff colours),
// callouts, and the section you are reading in the status line.

type Options = {
  width: number
  headings: boolean
  cards: boolean
  foldAt: number
  openWith: string
  nameFiles: boolean
}

type CodeInfo = { language: string; path: string; line: number }

type Block =
  | { kind: 'prose'; text: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'code'; info: CodeInfo; source: string; isClosed: boolean }
  | { kind: 'callout'; tone: Tone; label: string; text: string }
  | { kind: 'table'; raw: string; head: string[]; rows: string[][] }
  | { kind: 'rule' }

type Tone = 'note' | 'tip' | 'important' | 'warning' | 'caution'

// Element constructors of the terminal surface, as $.ui.resolve(e) hands them.
type Ui = Elements['terminal']

// The columns the engine keeps left of a reply's text, its bullet on the first.
const GUTTER = 2
// A folded block shows this many lines.
const FOLD_SHOW = 15

const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/
const CALLOUT =
  /^>\s*(?:\[!(note|tip|important|warning|caution)\]|\*\*(note|tip|important|warning|caution)\*\*:?)\s*(.*)$/i
const DIFF_LANGUAGES = new Set(['diff', 'patch'])
const TABLE_ROW = /^\s*\|.*\|\s*$/
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/
const THEMATIC_BREAK = /^ {0,3}([-*_])( *\1){2,} *$/

const TONE_COLOR: Record<Tone, string> = {
  note: 'suggestion',
  tip: 'success',
  important: 'claude',
  warning: 'warning',
  caution: 'error',
}

const TONE_MARK: Record<Tone, string> = {
  note: 'ℹ',
  tip: '✓',
  important: '!',
  warning: '▲',
  caution: '✕',
}

// Which code blocks the person unfolded, as `<message id>:<block index>`.
const expanded = atom({ plugin: 'reader', key: 'expanded' } as const, [])

// ---- Parsing ----

// A fence's info string: ```go, ```go:cmd/main.go, ```go title="cmd/main.go",
// ```cmd/main.go:42. A path may end in :line, :line-line or #Lline.
function parseInfo(raw: string): CodeInfo {
  const text = raw.trim()
  const attr = /(?:title|file|filename|path)=["']?([^"'\s]+)["']?/i.exec(text)
  const [first = '', second = ''] = text.replace(/\{.*\}/, '').split(/\s+/)
  let language = ''
  let path = attr?.[1] ?? ''
  const isPath = (word: string) => /[/\\]/.test(word) || /\.[A-Za-z0-9]{1,8}(?:[:#].*)?$/.test(word)
  const colon = /^([A-Za-z0-9_+#-]+):(.+)$/.exec(first)
  if (colon && !/^\d/.test(colon[2] ?? '')) {
    language = colon[1] ?? ''
    path ||= colon[2] ?? ''
  } else if (first && isPath(first) && !attr) {
    path = first
  } else {
    language = first
    if (!path && second && isPath(second)) {
      path = second
    }
  }
  let line = 0
  const at = /^(.*?)(?::(\d+)(?:-\d+)?|#L(\d+)(?:-L?\d+)?)$/.exec(path)
  if (at) {
    path = at[1] ?? path
    line = Number(at[2] ?? at[3] ?? 0)
  }

  return { language: language.toLowerCase(), path, line }
}

// Split a reply into top-level blocks: fences, headings, callouts, and the prose between.
function parse(text: string): Block[] {
  const blocks: Block[] = []
  const lines = text.split('\n')
  let prose: string[] = []
  const flush = () => {
    if (prose.join('').trim()) {
      blocks.push({ kind: 'prose', text: prose.join('\n').replace(/^\n+|\n+$/g, '') })
    }
    prose = []
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    const fence = FENCE.exec(line)
    if (fence) {
      flush()
      const indent = (fence[1] ?? '').length
      const mark = fence[2] ?? '```'
      const close = new RegExp(`^ {0,3}${mark[0] === '`' ? '`' : '~'}{${mark.length},}\\s*$`)
      const body: string[] = []
      let isClosed = false
      for (i++; i < lines.length; i++) {
        const inner = lines[i] ?? ''
        if (close.test(inner)) {
          isClosed = true
          break
        }
        // A fence indented (in a list) has its content indented as much.
        body.push(inner.replace(new RegExp(`^ {0,${indent}}`), ''))
      }
      blocks.push({ kind: 'code', info: parseInfo(fence[3] ?? ''), source: body.join('\n'), isClosed })
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      flush()
      blocks.push({ kind: 'heading', level: (heading[1] ?? '#').length, text: plain(heading[2] ?? '') })
      continue
    }
    if (TABLE_ROW.test(line) && TABLE_RULE.test(lines[i + 1] ?? '')) {
      flush()
      const cells = (row: string) => row.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())
      const raw = [line, lines[i + 1] ?? '']
      const head = cells(line)
      const rows: string[][] = []
      for (i += 2; i < lines.length && TABLE_ROW.test(lines[i] ?? ''); i++) {
        raw.push(lines[i] ?? '')
        rows.push(cells(lines[i] ?? ''))
      }
      i--
      blocks.push({ kind: 'table', raw: raw.join('\n'), head, rows })
      continue
    }
    // A break after a blank line; right under text, `---` makes that text a heading.
    if (THEMATIC_BREAK.test(line) && !(prose.at(-1) ?? '').trim()) {
      flush()
      blocks.push({ kind: 'rule' })
      continue
    }
    const callout = CALLOUT.exec(line)
    if (callout) {
      flush()
      const tone = (callout[1] ?? callout[2] ?? 'note').toLowerCase() as Tone
      const body = callout[3] ? [callout[3]] : []
      while (i + 1 < lines.length && /^>/.test(lines[i + 1] ?? '')) {
        i++
        body.push((lines[i] ?? '').replace(/^>\s?/, ''))
      }
      blocks.push({ kind: 'callout', tone, label: tone[0]?.toUpperCase() + tone.slice(1), text: body.join('\n').trim() })
      continue
    }
    prose.push(line)
  }
  flush()

  return blocks
}

// Heading text without inline markdown marks: a heading draws in one style.
function plain(text: string) {
  return text.replace(/\*\*|__|`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
}

// Code as the terminal should show it: tabs as four spaces, and an empty line
// as one space, which the code element would otherwise drop.
function forDisplay(source: string) {
  return source
    .replace(/\t/g, '    ')
    .split('\n')
    .map(line => (line === '' ? ' ' : line))
    .join('\n')
}

// A path as the code rule shows it: from the project folder, or from ~, and
// cut to its last two parts when still long.
function displayPath(path: string, cwd: string, home: string) {
  const full = absolute(path, cwd, home)
  const base = cwd.replace(/\/+$/, '')
  let shown = full.startsWith(`${base}/`) ? full.slice(base.length + 1) : home && full.startsWith(`${home}/`) ? `~${full.slice(home.length)}` : full
  if (shown.length > 40) {
    shown = `…/${shown.split('/').slice(-2).join('/')}`
  }

  return shown
}

// ---- Tables too wide for the reading width ----

// Words of `text` in lines of at most `width` characters; a longer word is cut.
function wrapText(text: string, width: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let rest = word
    while (textWidth(rest) > width) {
      if (line) {
        lines.push(line)
        line = ''
      }
      const [head, tail] = cut(rest, width)
      lines.push(head)
      rest = tail
    }
    if (!line) line = rest
    else if (textWidth(line) + 1 + textWidth(rest) <= width) line += ` ${rest}`
    else {
      lines.push(line)
      line = rest
    }
  }
  if (line || lines.length === 0) lines.push(line)

  return lines
}

// A cell's markdown as the pieces wrapping may not split: a code span, one word
// of bold, a link's words, a plain word; each with the width it shows at.
type Piece = { src: string; len: number }

function pieces(cell: string): Piece[] {
  const out: Piece[] = []
  const re = /(`+)([^`]*?)\1|\*\*([^*]+)\*\*|__([^_]+)__|\[([^\]]+)\]\([^)]*\)|([^\s`*_\[]+|\S)/g
  let end = -1
  for (const m of cell.matchAll(re)) {
    // Touching the piece before (`code`, or a word then a comma): one piece, no space between.
    const touches = m.index === end && out.length > 0
    end = m.index + m[0].length
    if (touches) {
      const last = out.pop() as Piece
      const [first, ...rest] = pieces(m[0])
      out.push({ src: last.src + (first?.src ?? ''), len: last.len + (first?.len ?? 0) }, ...rest)
      continue
    }
    if (m[1] !== undefined) out.push({ src: m[0], len: textWidth(m[2] ?? '') })
    else if (m[3] !== undefined || m[4] !== undefined) {
      for (const word of (m[3] ?? m[4] ?? '').split(/\s+/).filter(Boolean)) out.push({ src: `**${word}**`, len: textWidth(word) })
    } else if (m[5] !== undefined) {
      for (const word of m[5].split(/\s+/).filter(Boolean)) out.push({ src: word, len: textWidth(word) })
    } else if (m[6] !== undefined) out.push({ src: m[6], len: textWidth(m[6].replace(/\*\*|`/g, '')) })
  }
  return out
}

const visible = (cell: string) => {
  const ps = pieces(cell)
  return ps.reduce((sum, p) => sum + p.len, 0) + Math.max(0, ps.length - 1)
}

// The cell's lines of markdown, each showing at most `width` characters.
function wrapPieces(cell: string, width: number): string[] {
  const lines: string[] = []
  let line: Piece[] = []
  let used = 0
  const push = () => {
    if (line.length) lines.push(line.map(p => p.src).join(' '))
    line = []
    used = 0
  }
  for (const piece of pieces(cell)) {
    if (piece.len > width) {
      // Too long for any line: cut into plain chunks, a code span's kept as code.
      push()
      const isCode = piece.src.startsWith('`')
      let text = isCode ? piece.src.replace(/^`+|`+$/g, '') : piece.src.replace(/\*\*/g, '')
      while (text) {
        const [chunk, rest] = cut(text, width)
        if (!chunk) break
        lines.push(isCode ? `\`${chunk}\`` : chunk)
        text = rest
      }
      continue
    }
    if (used && used + 1 + piece.len > width) push()
    used += (used ? 1 : 0) + piece.len
    line.push(piece)
  }
  push()
  return lines.length ? lines : ['']
}

// A line that would read as a list, quote or heading on its own is escaped.
const asInline = (line: string) => line.replace(/^(\d+[.)]|[-*+>]|#{1,6})(?=\s|$)/, '\\$1')

type TableLine = { rule: string } | { head: string } | { cells: string[] }

// The lines a table draws as, its cells wrapped to fit `width`, in the engine's
// box style; null when it fits as it is and the engine should draw it.
function tableLines(head: string[], rows: string[][], width: number): { lines: TableLine[]; widths: number[] } | null {
  const count = Math.max(head.length, ...rows.map(r => r.length))
  const natural = Array.from({ length: count }, (_, c) =>
    Math.max(3, textWidth(plain(head[c] ?? '')), ...rows.map(r => visible(r[c] ?? ''))),
  )
  const frame = 3 * count + 1
  if (natural.reduce((s, w) => s + w, 0) + frame <= width) {
    return null
  }
  const room = Math.max(count * 6, width - frame)
  const widths = [...natural]
  // Narrow the widest column one character at a time until the table fits.
  while (widths.reduce((s, w) => s + w, 0) > room) {
    const widest = widths.indexOf(Math.max(...widths))
    if ((widths[widest] ?? 0) <= 6) break
    widths[widest] = (widths[widest] ?? 0) - 1
  }
  const rule = (l: string, m: string, r: string) => ({ rule: l + widths.map(w => '─'.repeat(w + 2)).join(m) + r })
  const lines: TableLine[] = [rule('┌', '┬', '┐')]
  // The header, centred and plain, as the engine draws its own.
  const headCells = widths.map((w, c) => wrapText(plain(head[c] ?? ''), w))
  for (let y = 0; y < Math.max(...headCells.map(h => h.length)); y++) {
    lines.push({
      head: `│ ${headCells
        .map((cell, c) => {
          const text = cell[y] ?? ''
          const w = widths[c] ?? 0
          return padTo(`${' '.repeat(Math.floor((w - textWidth(text)) / 2))}${text}`, w)
        })
        .join(' │ ')} │`,
    })
  }
  lines.push(rule('├', '┼', '┤'))
  rows.forEach((row, i) => {
    const wrapped = widths.map((w, c) => wrapPieces(row[c] ?? '', w))
    for (let y = 0; y < Math.max(...wrapped.map(w => w.length)); y++) {
      lines.push({ cells: wrapped.map(cell => cell[y] ?? '') })
    }
    lines.push(i === rows.length - 1 ? rule('└', '┴', '┘') : rule('├', '┼', '┤'))
  })
  if (rows.length === 0) lines.push(rule('└', '┴', '┘'))

  return { lines, widths }
}

// A diff as the engine's diff view reads it. Hunk headers are added where a
// model left them out and recounted everywhere, since a model's counts are
// often off and the engine then draws the whole diff as plain code; a context
// line gets its leading space back; file headers are dropped.
function asHunks(source: string) {
  const lines = source.split('\n').filter(l => !/^(---|\+\+\+) |^diff --git |^index [0-9a-f]/.test(l))
  while (lines.length && lines.at(-1) === '') lines.pop()
  if (!lines.some(l => l.startsWith('@@'))) lines.unshift('@@ -1 +1 @@')
  const out: string[] = []
  for (let i = 0; i < lines.length; ) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(lines[i] ?? '')
    i++
    if (!head) continue
    const body: string[] = []
    for (; i < lines.length && !(lines[i] ?? '').startsWith('@@'); i++) {
      const line = lines[i] ?? ''
      body.push(/^[ +\-\\]/.test(line) ? line : ` ${line}`)
    }
    const before = body.filter(l => !l.startsWith('+') && !l.startsWith('\\')).length
    const after = body.filter(l => !l.startsWith('-') && !l.startsWith('\\')).length
    out.push(`@@ -${head[1]},${before} +${head[2]},${after} @@${head[3] ?? ''}`, ...body)
  }
  return out.join('\n')
}

// ---- Layout estimate, for the section in the status line ----

function rowsOf(text: string, width: number) {
  const w = Math.max(10, width)

  return text.split('\n').reduce((rows, line) => rows + Math.max(1, Math.ceil(line.length / w)), 0)
}

// The row each block starts at, as this mod lays the reply out (estimated).
function blockRows(blocks: Block[], width: number, shownLines: (i: number) => number) {
  const starts: number[] = []
  let row = 0
  blocks.forEach((block, i) => {
    row += i === 0 ? 0 : 1
    starts.push(row)
    switch (block.kind) {
      case 'heading':
        row += block.level === 1 ? 2 : 1
        break
      case 'code': {
        const shown = block.source.split('\n').slice(0, shownLines(i)).join('\n')
        row += 2 + rowsOf(shown, width - 1) + (shownLines(i) < block.source.split('\n').length ? 1 : 0)
        break
      }
      case 'callout':
        row += 1 + rowsOf(block.text, width - 2)
        break
      case 'table':
        row += tableLines(block.head, block.rows, width)?.lines.length ?? 2 * block.rows.length + 3
        break
      case 'rule':
        row += 1
        break
      default:
        row += rowsOf(block.text, width - 2)
    }
  })

  return { starts, total: Math.max(1, row) }
}

// ---- Drawing ----

type FileLink = { label: string; href: string; onPress: () => void }
type Fold = { hidden: number; isOpen: boolean; key: string; onToggle: () => void }

// Code between two thin rules: the language and file on the top one. No side
// borders, so a mouse selection copies the code alone.
function codeCard(
  ui: Ui,
  key: string,
  info: CodeInfo,
  source: string,
  width: number,
  file?: FileLink,
  fold?: Fold,
  drawing?: string[] | null,
) {
  const { Box, Text, Code, Markdown, Button } = ui
  const isDiff = DIFF_LANGUAGES.has(info.language)
  const language = info.language && info.language !== 'text' && info.language !== 'txt' ? info.language : ''
  const pathLabel = file ? file.label : info.path ? `${info.path}${info.line ? `:${info.line}` : ''}` : ''
  const hasHead = Boolean(language || pathLabel)
  const used = (hasHead ? 3 : 0) + language.length + (language && pathLabel ? 3 : 0) + pathLabel.length + (hasHead ? 1 : 0)
  const rest = Math.max(4, width - used)
  const shown = forDisplay(fold && !fold.isOpen ? source.split('\n').slice(0, FOLD_SHOW).join('\n') : source)

  return (
    <Box key={key} flexDirection="column">
      <Box flexDirection="row">
        {hasHead ? <Text color="subtle">── </Text> : null}
        {language ? <Text color="inactive">{language}</Text> : null}
        {language && pathLabel ? <Text color="subtle"> · </Text> : null}
        {file ? (
          <Markdown
            key={`${key}-file`}
            dimColor
            text={`[${file.label}](${file.href})`}
            pressableLinks={[file.href]}
            onLinkPress={() => file.onPress()}
          />
        ) : pathLabel ? (
          <Text color="inactive">{pathLabel}</Text>
        ) : null}
        <Text color="subtle">{(hasHead ? ' ' : '') + '─'.repeat(rest)}</Text>
      </Box>
      <Box paddingLeft={1}>
        {drawing ? (
          <Code source={drawing.join('\n')} wrap="truncate-end" />
        ) : isDiff ? (
          <Code source={forDisplay(asHunks(source))} format="diff" {...(info.path ? { path: info.path } : {})} />
        ) : (
          <Code
            source={shown}
            {...(language && !DIFF_LANGUAGES.has(language) ? { language } : {})}
            {...(info.path ? { path: info.path } : {})}
            wrap="wrap"
          />
        )}
      </Box>
      {fold ? (
        <Box paddingLeft={1}>
          <Button
            key={fold.key}
            plain
            dimColor
            label={fold.isOpen ? '▴ fold' : `▸ ${fold.hidden} more lines`}
            onPress={() => fold.onToggle()}
          />
        </Box>
      ) : null}
      <Text color="subtle">{'─'.repeat(Math.max(4, width))}</Text>
    </Box>
  )
}

// `key` is also what the outline scrolls the transcript to.
function heading(ui: Ui, key: string, level: number, text: string, width: number) {
  const { Box, Text } = ui
  if (level === 1) {
    return (
      <Box key={key} flexDirection="column">
        <Text bold color="claude">
          {text}
        </Text>
        <Text color="subtle">{'─'.repeat(Math.max(8, Math.min(width, text.length + 8)))}</Text>
      </Box>
    )
  }
  if (level === 2) {
    // A long heading wraps under its own first line, not under the bar.
    return (
      <Box key={key} flexDirection="row">
        <Text color="claude">▍ </Text>
        <Box flexShrink={1}>
          <Text bold>{text}</Text>
        </Box>
      </Box>
    )
  }

  // ### in the accent colour, so it stands apart from bold words in the text;
  // #### and below dim.
  return (
    <Box key={key}>
      <Text bold color={level === 3 ? 'claude' : 'inactive'}>
        {text}
      </Text>
    </Box>
  )
}

// A table that fits is the engine's own; a wider one is drawn here, cells wrapped.
function table(ui: Ui, key: string, raw: string, head: string[], rows: string[][], width: number) {
  const { Box, Text, Markdown } = ui
  const drawn = tableLines(head, rows, width)
  if (!drawn) {
    return <Markdown key={key} text={raw} />
  }

  // Each cell line is drawn by the engine's Markdown, so code, bold and links
  // look as they do in the text around the table.
  return (
    <Box key={key} flexDirection="column">
      {drawn.lines.map((line, i) =>
        'cells' in line ? (
          <Box key={`${key}-${i}`} flexDirection="row">
            <Text>│ </Text>
            {line.cells.map((cell, c) => [
              <Box key={`${key}-${i}-${c}`} width={drawn.widths[c] ?? 1} flexShrink={0}>
                {cell ? <Markdown key={`${key}-${i}-${c}-md`} text={asInline(cell)} /> : <Text> </Text>}
              </Box>,
              <Text key={`${key}-${i}-${c}-bar`}>{c === line.cells.length - 1 ? ' │' : ' │ '}</Text>,
            ])}
          </Box>
        ) : (
          <Text key={`${key}-${i}`} wrap="truncate-end">
            {'rule' in line ? line.rule : line.head}
          </Text>
        ),
      )}
    </Box>
  )
}

// A coloured label and the text indented under it: no frame to copy along.
function callout(ui: Ui, key: string, tone: Tone, label: string, text: string) {
  const { Box, Text, Markdown } = ui

  return (
    <Box key={key} flexDirection="column">
      <Text bold color={TONE_COLOR[tone]}>
        {TONE_MARK[tone]} {label}
      </Text>
      {text ? (
        <Box paddingLeft={2}>
          <Markdown text={text} />
        </Box>
      ) : null}
    </Box>
  )
}

// ---- Opening a file named on a code block ----

function absolute(path: string, cwd: string, home: string) {
  if (path.startsWith('/')) {
    return path
  }
  if (path.startsWith('~/')) {
    return `${home}${path.slice(1)}`
  }

  return `${cwd.replace(/\/+$/, '')}/${path.replace(/^\.\//, '')}`
}

// The person's command (`{path}`, `{line}`), else their editor in a tmux split
// beside Claude, else the default app.
async function openFile($: EngineInterface, path: string, line: number, command: string) {
  const at = String(line > 0 ? line : 1)
  const dir = path.slice(0, path.lastIndexOf('/')) || '/'
  let argv: string[]
  if (command.trim()) {
    const words = command.trim().split(/\s+/)
    argv = words.map(w => w.replaceAll('{path}', path).replaceAll('{line}', at))
    if (!command.includes('{path}')) {
      argv.push(path)
    }
  } else if (await $.env.get('TMUX')) {
    const editor = (await $.env.get('VISUAL')) || (await $.env.get('EDITOR')) || 'nvim'
    const pane = (await $.env.get('TMUX_PANE')) ?? ''
    argv = [
      'tmux', 'split-window', '-h', ...(pane ? ['-t', pane] : []), '-c', dir,
      '-e', `PATH=${(await $.env.get('PATH')) ?? ''}`,
      'sh', '-c', 'exec $0 "+$1" "$2"', editor, at, path,
    ]
  } else {
    argv = ['open', '--', path]
  }
  const ran = await $.process.run(argv, { timeoutMs: 10_000 }).catch((error: unknown) => ({
    exitCode: 1,
    stderr: error instanceof Error ? error.message : String(error),
  }))
  if (ran.exitCode !== 0) {
    $.ui.toast(`reader: could not open ${path}: ${ran.stderr.trim().split('\n')[0] ?? ''}`)
  }
}

// ---- Replies kept for the outline and the browser view ----

type Reply = { id: string; title: string; text: string; headings: { index: number; level: number; text: string }[] }

const OUTLINE = 'reader-outline'
// Recent replies by message id, oldest first; `latest` is the newest with sections.
const replies = new Map<string, Reply>()
let latest: string | null = null

function remember($: EngineInterface, id: string, text: string, blocks: Block[]) {
  const headings = blocks.flatMap((block, index) =>
    block.kind === 'heading' && block.level <= 3 ? [{ index, level: block.level, text: block.text }] : [],
  )
  const known = replies.get(id)
  if (known?.text === text) {
    return
  }
  const h1 = headings.find(one => one.level === 1)
  const firstLine = text.split('\n').find(l => l.trim())?.replace(/^#+\s*/, '').trim() ?? 'Reply'
  replies.set(id, { id, title: h1?.text ?? firstLine.slice(0, 80), text, headings })
  if (replies.size > 30) {
    const oldest = replies.keys().next().value
    if (oldest !== undefined) replies.delete(oldest)
  }
  if (headings.filter(one => one.level <= 2).length >= 2 && latest !== id) {
    latest = id
    $.ui.invalidate('ui.render')
  }
}

// The reply being read: the one whose section shows beside the prompt, else the newest with sections.
function current(): Reply | null {
  return (section ? replies.get(section.owner) : undefined) ?? (latest ? replies.get(latest) : undefined) ?? null
}

// Writes the reply as an HTML page in the plugin's data folder and opens it in the browser.
async function openInBrowser($: EngineInterface, reply: Reply): Promise<string> {
  const data = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA
  if (!data) {
    return 'reader: no data folder to write the page to'
  }
  const dir = `${data}/view`
  const file = `${dir}/${reply.id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80)}.html`
  await $.process.run(['mkdir', '-p', dir], { timeoutMs: 5_000 })
  await $.fs.write(file, toHtml(reply.text, reply.title))
  const isMac = (await $.process.run(['uname', '-s'], { timeoutMs: 3_000 })).stdout.trim() === 'Darwin'
  const ran = await $.process.run([isMac ? 'open' : 'xdg-open', file], { timeoutMs: 10_000 })

  return ran.exitCode === 0 ? `Opened “${reply.title}” in your browser.` : `reader: could not open ${file}: ${ran.stderr.trim()}`
}

// ---- Hooks ----

// The section being read, drawn right of the prompt, and the message it is in.
let section: { text: string; owner: string } | null = null

// Version 0.2.0 showed the section as a status line; take one left from it down once.
let isStatusCleared = false

// Change the section shown; the cell beside the prompt is drawn again only on a change.
function showSection($: EngineInterface, next: { text: string; owner: string } | null) {
  if (section?.text === next?.text && section?.owner === next?.owner) {
    return
  }
  section = next
  $.ui.invalidate('ui.render')
}

export const register: Register = (on, options) => {
  const opts: Options = {
    width: 100,
    headings: true,
    cards: true,
    foldAt: 25,
    openWith: '',
    nameFiles: false,
    ...(options as Partial<Options>),
  }

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'reader',
      description: 'Reader: `outline` shows the sections of the reply you are reading; `open` opens it in your browser',
    })

    return next(e)
  })

  on('command.run', { command: 'reader' }, async ($, e) => {
    const arg = (e.args ?? '').trim()
    if (arg === 'open') {
      const reply = current() ?? [...replies.values()].at(-1) ?? null
      return { text: reply ? await openInBrowser($, reply) : 'reader: no reply to open yet.' }
    }
    if (arg === 'outline' || arg === '') {
      const pane = (await $.ui.panes().catch(() => [])).find(p => p.id === OUTLINE)
      if (pane?.isShown) {
        await $.ui.close({ id: OUTLINE }).catch(() => undefined)
        return { text: 'Outline closed.' }
      }
      const placed = await $.ui.open({ id: OUTLINE, title: 'Outline' })
      return { text: placed.isPlaced ? 'Outline open: click a section to jump to it.' : 'reader: this window cannot show a side pane here.' }
    }
    return { text: 'Usage: /reader outline | /reader open' }
  })

  // The outline of the reply being read; a click scrolls the transcript to that heading.
  on('ui.render', { component: 'Pane', requestId: OUTLINE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const reply = current()
    if (!reply || reply.headings.length === 0) {
      return (
        <Box flexDirection="column">
          <Text dimColor>No reply with sections yet.</Text>
        </Box>
      )
    }
    const reading = section?.owner === reply.id ? section.text : ''
    const room = Math.max(10, (e.props.bodyColumns ?? 40) - 4)
    const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t)

    return (
      <Box flexDirection="column">
        <Text bold color="claude">
          {cut(reply.title, room + 2)}
        </Text>
        <Text color="subtle">{'─'.repeat(Math.min(room + 2, 40))}</Text>
        {reply.headings
          .filter(entry => entry.level > 1)
          .map(entry => {
            const isHere = reading.endsWith(`  ${entry.text}`)
            const indent = entry.level === 3 ? '  ' : ''
            return (
              <Button
                key={`go-${reply.id}-${entry.index}`}
                plain
                {...(entry.level === 3 && !isHere ? { dimColor: true } : {})}
                label={`${isHere ? '▸ ' : '  '}${indent}${cut(entry.text, room - indent.length)}`}
                onPress={() => $.ui.scroll({ to: { key: `h-${reply.id}-${entry.index}` }, block: 'start' })}
              />
            )
          })}
        <Box marginTop={1}>
          <Button key="open-browser" plain dimColor label="↗ open in browser" onPress={() => openInBrowser($, reply)} />
        </Box>
      </Box>
    )
  })

  // Opt-in: ask Claude to name the file on a code fence, so the reader can link it.
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    if (!opts.nameFiles) {
      return composed
    }

    return {
      ...composed,
      sections: [
        ...composed.sections,
        {
          id: 'reader-name-files',
          scope: 'session',
          text: 'When a code block shows code from a file in this project, put its path after the language on the fence line, relative to the working directory, with the first line number when known: ```go cmd/server/main.go:42',
        },
      ],
    }
  })

  // The section being read, dim, floating just above the prompt's right edge.
  // The cell itself is zero columns wide, so the input box never gives up width.
  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    if (e.component !== 'BesidePrompt' || e.surface !== 'terminal' || !section) {
      return next(e)
    }
    const { Box, Text } = $.ui.resolve(e)
    const room = Math.max(0, e.props.floatColumns - 2)
    if (room < 8) {
      return next(e)
    }
    const text = section.text.length > room ? `${section.text.slice(0, room - 1)}…` : section.text

    return (
      <Box width={0}>
        <Box position="absolute" anchor="above" right={0}>
          <Text color="inactive">{text}</Text>
        </Box>
      </Box>
    )
  })

  // A fence while it streams in: the reply hook draws the finished reply itself.
  on('ui.render', { component: 'CodeBlock' }, async ($, e, next) => {
    if (!opts.cards || e.component !== 'CodeBlock' || e.surface !== 'terminal' || !e.props.isClosed) {
      return next(e)
    }
    const ui = $.ui.resolve(e)
    const columns = (e.viewport?.columns ?? 100) - GUTTER
    const width = opts.width > 0 ? Math.min(columns, opts.width) : columns

    const drawing = e.props.language === 'mermaid' ? renderMermaid(e.props.source, Math.max(20, width) - 1) : null

    return codeCard(
      ui,
      'code',
      { language: e.props.language, path: '', line: 0 },
      e.props.source,
      Math.max(20, width),
      undefined,
      undefined,
      drawing,
    )
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.component !== 'AssistantMessage' || e.surface !== 'terminal' || e.props.isSummary) {
      return next(e)
    }
    if (!isStatusCleared) {
      isStatusCleared = true
      $.ui.status(undefined)
    }
    const columns = e.viewport?.columns ?? 0
    const blocks = parse(e.props.text)
    const ui = $.ui.resolve(e)
    const { Box, Text, Markdown } = ui
    const id = e.requestId
    const open = new Set(await read($, expanded))
    const cwd = await $.session.cwd()
    const home = (await $.env.get('HOME')) ?? ''

    // Every reply is laid out here: the engine refuses a width around its own drawing.
    const body = Math.max(
      20,
      (opts.width > 0 ? Math.min(columns || opts.width + GUTTER, opts.width + GUTTER) : columns || 100) - GUTTER,
    )
    // Mermaid blocks drawn as diagrams; null where the renderer declines.
    const drawings = new Map<number, string[] | null>()
    blocks.forEach((block, i) => {
      if (block.kind === 'code' && block.info.language === 'mermaid') {
        drawings.set(i, renderMermaid(block.source, body - 1))
      }
    })
    const isFoldable = (block: Block, i: number) =>
      opts.foldAt > 0 &&
      block.kind === 'code' &&
      !DIFF_LANGUAGES.has(block.info.language) &&
      !drawings.get(i) &&
      block.source.split('\n').length > opts.foldAt &&
      !open.has(`${id}:${i}`)
    const shownLines = (i: number) => {
      const block = blocks[i]
      return block && isFoldable(block, i) ? FOLD_SHOW : Number.MAX_SAFE_INTEGER
    }

    // Kept for the outline and the browser view.
    remember($, id, e.props.text, blocks)

    // The section being read, beside the prompt, for a long reply scrolled past its top.
    // Sections are its ## headings; a lone # title above them is not one.
    const headed = blocks.map((block, i) => ({ block, i })).filter(({ block }) => block.kind === 'heading')
    const level2 = headed.filter(({ block }) => block.kind === 'heading' && block.level === 2)
    const sections =
      level2.length >= 2 ? level2 : headed.filter(({ block }) => block.kind === 'heading' && block.level <= 2)
    const seen = e.props.onScreen
    if (seen && seen.first > 0 && sections.length >= 2) {
      const measured = blocks.map((block, i): Block => {
        const drawing = drawings.get(i)
        return block.kind === 'code' && drawing ? { ...block, source: drawing.join('\n') } : block
      })
      const { starts, total } = blockRows(measured, body, shownLines)
      const scale = seen.of / total
      let current = -1
      sections.forEach(({ i }, n) => {
        if ((starts[i] ?? 0) * scale <= seen.first + 1) {
          current = n
        }
      })
      const reading = sections[current]
      if (reading && reading.block.kind === 'heading') {
        showSection($, { text: `§ ${current + 1}/${sections.length}  ${reading.block.text}`, owner: id })
      } else if (section?.owner === id) {
        showSection($, null)
      }
    } else if (section?.owner === id) {
      showSection($, null)
    }

    // A named file that exists becomes a link that opens it.
    const links = new Map<number, FileLink>()
    for (const [i, block] of blocks.entries()) {
      if (block.kind !== 'code' || !block.info.path) {
        continue
      }
      const path = absolute(block.info.path, cwd, home)
      if (!(await $.fs.exists(path).catch(() => false))) {
        continue
      }
      const line = block.info.line
      links.set(i, {
        label: `${displayPath(block.info.path, cwd, home)}${line ? `:${line}` : ''}`,
        href: `file://${encodeURI(path)}`,
        onPress: () => void openFile($, path, line, opts.openWith),
      })
    }

    const drawBlock = (block: Block, i: number) => {
      const key = `c${i}`
      switch (block.kind) {
        case 'heading':
          return opts.headings
            ? heading(ui, `h-${id}-${i}`, block.level, block.text, body)
            : <Markdown key={key} text={`${'#'.repeat(block.level)} ${block.text}`} />
        case 'code': {
          if (!opts.cards) {
            return <Markdown key={key} text={`\`\`\`${block.info.language}\n${block.source}\n\`\`\``} />
          }
          const lines = block.source.split('\n').length
          const foldKey = `${id}:${i}`
          const drawing = drawings.get(i)
          const isLong =
            opts.foldAt > 0 && !DIFF_LANGUAGES.has(block.info.language) && !drawing && lines > opts.foldAt
          const fold: Fold | undefined = isLong
            ? {
                hidden: lines - FOLD_SHOW,
                isOpen: open.has(foldKey),
                key: `fold-${id}-${i}`,
                onToggle: () =>
                  void update($, expanded, list =>
                    list.includes(foldKey) ? list.filter(k => k !== foldKey) : [...list, foldKey].slice(-200),
                  ),
              }
            : undefined

          const info = block.info.path ? { ...block.info, path: displayPath(block.info.path, cwd, home) } : block.info

          return codeCard(ui, key, info, block.source, body, links.get(i), fold, drawing)
        }
        case 'callout':
          return callout(ui, key, block.tone, block.label, block.text)
        case 'table':
          return table(ui, key, block.raw, block.head, block.rows, body)
        case 'rule':
          return <Text key={key} color="subtle">{'╌'.repeat(body)}</Text>
        default:
          return <Markdown key={key} text={block.text} />
      }
    }

    // The engine's own layout: a bullet opening the reply, then a two-column gutter.
    return (
      <Box flexDirection="row">
        <Box width={GUTTER} flexShrink={0}>
          <Text>{e.props.isFirstOfReply ? '⏺' : ' '}</Text>
        </Box>
        <Box flexDirection="column" width={body}>
          {blocks.map((block, i) => (
            // One blank line between blocks, as Markdown spaces its own.
            <Box key={`b${i}`} flexDirection="column" marginTop={i === 0 ? 0 : 1}>
              {drawBlock(block, i)}
            </Box>
          ))}
        </Box>
      </Box>
    )
  })
}
