import { charWidth, cut, textWidth } from './width'

// Mermaid to box-drawing text, on this machine: flowcharts (TD/TB/BT, LR/RL) and
// sequence diagrams. Returns the drawing's lines, or null for anything it does not
// draw (another diagram type, a parse it cannot make sense of, wider than `maxWidth`),
// in which case the caller shows the source.

type Shape = 'box' | 'round' | 'decision'
type Node = { id: string; label: string; shape: Shape; isDummy?: boolean }
type Edge = { from: string; to: string; label: string; hasArrow: boolean }

// ---- A grid of cells whose line pieces merge into the right box-drawing glyph ----

const UP = 1
const DOWN = 2
const LEFT = 4
const RIGHT = 8
const GLYPH: Record<number, string> = {
  [UP | DOWN]: '│', [LEFT | RIGHT]: '─', [UP]: '│', [DOWN]: '│', [LEFT]: '─', [RIGHT]: '─',
  [DOWN | RIGHT]: '┌', [DOWN | LEFT]: '┐', [UP | RIGHT]: '└', [UP | LEFT]: '┘',
  [UP | DOWN | RIGHT]: '├', [UP | DOWN | LEFT]: '┤', [LEFT | RIGHT | DOWN]: '┬', [LEFT | RIGHT | UP]: '┴',
  [UP | DOWN | LEFT | RIGHT]: '┼',
}

class Grid {
  private text: string[][] = []
  private lines: number[][] = []

  private ensure(x: number, y: number) {
    while (this.text.length <= y) {
      this.text.push([])
      this.lines.push([])
    }
    const row = this.text[y] ?? []
    const bits = this.lines[y] ?? []
    while (row.length <= x) {
      row.push(' ')
      bits.push(0)
    }
  }

  put(x: number, y: number, ch: string) {
    if (x < 0 || y < 0) return
    this.ensure(x, y)
    const row = this.text[y]
    const bits = this.lines[y]
    if (row && bits) {
      row[x] = ch
      bits[x] = -1
    }
  }

  // Writes text from column x; a wide character takes two cells, the second
  // left empty so the row joins up to the right width.
  write(x: number, y: number, text: string) {
    let at = x
    for (const ch of text) {
      this.put(at, y, ch)
      if (charWidth(ch) === 2) this.put(at + 1, y, '')
      at += Math.max(1, charWidth(ch))
    }
  }

  // Writes text into cells no line or text holds yet, stopping at the first that is held.
  label(x: number, y: number, text: string) {
    let at = x
    for (const ch of text) {
      const w = Math.max(1, charWidth(ch))
      for (let k = 0; k < w; k++) {
        this.ensure(at + k, y)
        if ((this.lines[y]?.[at + k] ?? 0) !== 0 || this.text[y]?.[at + k] !== ' ') return
      }
      this.write(at, y, ch)
      at += w
    }
  }

  line(x: number, y: number, dirs: number) {
    if (x < 0 || y < 0) return
    this.ensure(x, y)
    const bits = this.lines[y]
    if (bits && (bits[x] ?? 0) >= 0) {
      bits[x] = (bits[x] ?? 0) | dirs
    }
  }

  hline(x1: number, x2: number, y: number) {
    const [a, b] = x1 <= x2 ? [x1, x2] : [x2, x1]
    for (let x = a; x <= b; x++) {
      this.line(x, y, (x > a ? LEFT : 0) | (x < b ? RIGHT : 0))
    }
  }

  vline(x: number, y1: number, y2: number) {
    const [a, b] = y1 <= y2 ? [y1, y2] : [y2, y1]
    for (let y = a; y <= b; y++) {
      this.line(x, y, (y > a ? UP : 0) | (y < b ? DOWN : 0))
    }
  }

  render(): string[] {
    return this.text.map((row, y) =>
      row
        .map((ch, x) => {
          const bits = this.lines[y]?.[x] ?? 0
          return bits > 0 ? (GLYPH[bits] ?? '┼') : ch
        })
        .join('')
        .replace(/\s+$/, ''),
    )
  }
}

// ---- Parsing ----

const OPENERS: [string, string, Shape][] = [
  ['([', '])', 'round'], ['((', '))', 'round'], ['[[', ']]', 'box'], ['[(', ')]', 'round'],
  ['{{', '}}', 'decision'], ['[/', '/]', 'box'], ['[\\', '\\]', 'box'], ['[', ']', 'box'],
  ['(', ')', 'round'], ['{', '}', 'decision'], ['>', ']', 'box'],
]

function cleanLabel(text: string) {
  return text
    .trim()
    .replace(/^"(.*)"$/s, '$1')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
}

// One node at the start of `s`: its id, label and shape, and what follows it.
function readNode(s: string): { node: Node; rest: string } | null {
  const id = /^\s*([A-Za-z0-9_][\w.\-]*)/.exec(s)
  if (!id || !id[1]) return null
  let rest = s.slice(id[0].length)
  for (const [open, close, shape] of OPENERS) {
    if (rest.startsWith(open)) {
      const end = rest.indexOf(close, open.length)
      if (end < 0) return null
      return { node: { id: id[1], label: cleanLabel(rest.slice(open.length, end)), shape }, rest: rest.slice(end + close.length) }
    }
  }
  rest = rest.replace(/^:::\w+/, '')
  return { node: { id: id[1], label: '', shape: 'box' }, rest }
}

// One link at the start of `s`: its label and whether it ends in an arrow.
function readLink(s: string): { label: string; hasArrow: boolean; rest: string } | null {
  const text = /^\s*(--|==|-\.)\s+([^|]+?)\s+(-->|==>|\.->|---|===|\.-|--x|--o)/.exec(s)
  if (text) {
    return { label: cleanLabel(text[2] ?? ''), hasArrow: /[>xo]$/.test(text[3] ?? ''), rest: s.slice(text[0].length) }
  }
  const link = /^\s*<?(-{2,}>|-{3,}|={2,}>|={3,}|-\.+->|-\.+-|-{2,}[ox]|~{3,})\s*(?:\|([^|]*)\|)?/.exec(s)
  if (link) {
    return { label: cleanLabel(link[2] ?? ''), hasArrow: /[>xo]$/.test(link[1] ?? ''), rest: s.slice(link[0].length) }
  }
  return null
}

function parseFlowchart(lines: string[]) {
  const nodes = new Map<string, Node>()
  const edges: Edge[] = []
  const note = (node: Node) => {
    const known = nodes.get(node.id)
    if (!known) nodes.set(node.id, { ...node, label: node.label || node.id })
    else if (node.label) nodes.set(node.id, { ...known, label: node.label, shape: node.shape })
  }
  for (const raw of lines) {
    for (const statement of raw.split(';')) {
      const s = statement.trim()
      if (!s || /^(%%|subgraph\b|end\b|classDef\b|class\b|style\b|linkStyle\b|click\b|direction\b)/.test(s)) continue
      let read = readNode(s)
      if (!read) return null
      note(read.node)
      let from = read.node.id
      let rest = read.rest
      while (rest.trim()) {
        const link = readLink(rest)
        if (!link) return null
        const to = readNode(link.rest)
        if (!to) return null
        note(to.node)
        edges.push({ from, to: to.node.id, label: link.label, hasArrow: link.hasArrow })
        from = to.node.id
        rest = to.rest
        read = to
      }
    }
  }
  return nodes.size ? { nodes, edges } : null
}

// ---- Layered layout ----

// Ranks by longest path from the sources, back edges of cycles left out.
function rank(nodes: Map<string, Node>, edges: Edge[]) {
  const out = new Map<string, string[]>()
  for (const e of edges) out.set(e.from, [...(out.get(e.from) ?? []), e.to])
  const state = new Map<string, 1 | 2>()
  const order: string[] = []
  const back = new Set<Edge>()
  const visit = (id: string) => {
    state.set(id, 1)
    for (const e of edges.filter(x => x.from === id)) {
      const s = state.get(e.to)
      if (s === 1) back.add(e)
      else if (!s) visit(e.to)
    }
    state.set(id, 2)
    order.push(id)
  }
  for (const id of nodes.keys()) if (!state.get(id)) visit(id)
  order.reverse()
  const ranks = new Map<string, number>([...nodes.keys()].map(id => [id, 0]))
  for (const id of order) {
    for (const e of edges) {
      if (e.from === id && !back.has(e)) ranks.set(e.to, Math.max(ranks.get(e.to) ?? 0, (ranks.get(id) ?? 0) + 1))
    }
  }
  return { ranks, forward: edges.map(e => (back.has(e) ? { ...e, from: e.to, to: e.from } : e)) }
}

type Layout = { layers: string[][]; nodes: Map<string, Node>; edges: Edge[] }

function layer(nodes: Map<string, Node>, edges: Edge[]): Layout {
  const { ranks, forward } = rank(nodes, edges)
  const all = new Map(nodes)
  const split: Edge[] = []
  let n = 0
  // Edges over several ranks pass through one dummy node per rank between.
  for (const e of forward) {
    const a = ranks.get(e.from) ?? 0
    const b = ranks.get(e.to) ?? 0
    if (b - a <= 1) {
      split.push(e)
      continue
    }
    let prev = e.from
    for (let r = a + 1; r < b; r++) {
      const id = `\u0000d${n++}`
      all.set(id, { id, label: '', shape: 'box', isDummy: true })
      ranks.set(id, r)
      split.push({ from: prev, to: id, label: r === a + 1 ? e.label : '', hasArrow: false })
      prev = id
    }
    split.push({ from: prev, to: e.to, label: '', hasArrow: e.hasArrow })
  }
  const depth = Math.max(0, ...ranks.values())
  const layers: string[][] = Array.from({ length: depth + 1 }, () => [])
  for (const id of all.keys()) layers[ranks.get(id) ?? 0]?.push(id)
  // A few barycenter sweeps to cut crossings.
  for (let sweep = 0; sweep < 4; sweep++) {
    for (let r = 1; r < layers.length; r++) {
      const above = layers[r - 1] ?? []
      const at = (id: string) => {
        const ps = split.filter(e => e.to === id).map(e => above.indexOf(e.from)).filter(i => i >= 0)
        return ps.length ? ps.reduce((s, i) => s + i, 0) / ps.length : Number.MAX_SAFE_INTEGER
      }
      const keyed = (layers[r] ?? []).map((id, i) => ({ id, key: at(id), i }))
      keyed.sort((x, y) => (x.key === y.key ? x.i - y.i : x.key - y.key))
      layers[r] = keyed.map(k => k.id)
    }
  }
  return { layers, nodes: all, edges: split }
}

// Places each layer's nodes along one axis so a node's centre lines up with its
// parents' (then its children's), keeping order and `gap` cells between nodes.
// A chain then draws as a straight line instead of jogging at every box.
function align(layout: Layout, size: (id: string) => number, gap: number) {
  const start = new Map<string, number>()
  const centre = (id: string) => (start.get(id) ?? 0) + Math.floor((size(id) - 1) / 2)
  const parents = (id: string) => layout.edges.filter(e => e.to === id).map(e => e.from)
  const children = (id: string) => layout.edges.filter(e => e.from === id).map(e => e.to)
  for (const ids of layout.layers) {
    let at = 0
    for (const id of ids) {
      start.set(id, at)
      at += size(id) + gap
    }
  }
  const pass = (order: number[], refs: (id: string) => string[]) => {
    for (const r of order) {
      let end = Number.NEGATIVE_INFINITY
      for (const id of layout.layers[r] ?? []) {
        const others = refs(id).filter(o => start.has(o))
        const want = others.length
          ? Math.round(others.reduce((sum, o) => sum + centre(o), 0) / others.length) - Math.floor((size(id) - 1) / 2)
          : (start.get(id) ?? 0)
        const placed = Math.max(want, end + gap)
        start.set(id, placed)
        end = placed + size(id)
      }
    }
  }
  const down = layout.layers.map((_, r) => r).slice(1)
  const up = layout.layers.map((_, r) => r).slice(0, -1).reverse()
  // Children under their parents, then each parent over the middle of its children.
  pass(down, parents)
  pass(up, children)
  const least = Math.min(...start.values())
  for (const [id, at] of start) start.set(id, at - least)

  return start
}

// A box's width: its text and padding, made odd so the box has a middle column
// for a line or arrow to meet exactly.
const boxWidth = (text: string) => textWidth(text) + 4 + ((textWidth(text) + 4) % 2 === 0 ? 1 : 0)

const shown = (node: Node) => (node.shape === 'decision' ? `◇ ${node.label}` : node.label)

function drawBox(grid: Grid, x: number, y: number, w: number, node: Node) {
  const round = node.shape === 'round'
  const [tl, tr, bl, br] = round ? ['╭', '╮', '╰', '╯'] : ['┌', '┐', '└', '┘']
  grid.put(x, y, tl)
  grid.put(x + w - 1, y, tr)
  grid.put(x, y + 2, bl)
  grid.put(x + w - 1, y + 2, br)
  for (let i = 1; i < w - 1; i++) {
    grid.put(x + i, y, '─')
    grid.put(x + i, y + 2, '─')
  }
  grid.put(x, y + 1, '│')
  grid.put(x + w - 1, y + 1, '│')
  const text = shown(node)
  grid.write(x + 2, y + 1, text)
}

function drawTD(layout: Layout): string[] {
  const grid = new Grid()
  const width = (id: string) => {
    const node = layout.nodes.get(id)
    return node?.isDummy ? 1 : boxWidth(shown(node ?? { id, label: id, shape: 'box' }))
  }
  const starts = align(layout, width, 3)
  const pos = new Map<string, { x: number; y: number; w: number; cx: number }>()
  layout.layers.forEach((ids, r) => {
    for (const id of ids) {
      const w = width(id)
      const x = starts.get(id) ?? 0
      pos.set(id, { x, y: r * 6, w, cx: x + Math.floor((w - 1) / 2) })
    }
  })
  for (const [id, p] of pos) {
    const node = layout.nodes.get(id)
    if (!node) continue
    if (node.isDummy) grid.vline(p.cx, p.y, p.y + 2)
    else drawBox(grid, p.x, p.y, p.w, node)
  }
  for (const e of layout.edges) {
    const a = pos.get(e.from)
    const b = pos.get(e.to)
    if (!a || !b) continue
    const sy = a.y + 3
    grid.vline(a.cx, sy, sy + 1)
    grid.hline(a.cx, b.cx, sy + 1)
    grid.vline(b.cx, sy + 1, sy + 2)
    if (!layout.nodes.get(e.from)?.isDummy) grid.put(a.cx, a.y + 2, '┬')
    if (layout.nodes.get(e.to)?.isDummy) grid.vline(b.cx, sy + 2, b.y)
    else if (e.hasArrow) grid.put(b.cx, sy + 2, '▼')
    // Beside the arrowhead, so two labelled edges out of one node both show.
    if (e.label) grid.label(b.cx + 2, sy + 2, e.label)
  }
  return grid.render()
}

function drawLR(layout: Layout): string[] {
  const grid = new Grid()
  const width = (id: string) => {
    const node = layout.nodes.get(id)
    return node?.isDummy ? 0 : boxWidth(shown(node ?? { id, label: id, shape: 'box' }))
  }
  const longest = Math.max(0, ...layout.edges.map(e => textWidth(e.label)))
  const gap = Math.max(8, longest + 6)
  const colWidth = layout.layers.map(l => Math.max(1, ...l.map(width)))
  const tops = align(layout, () => 3, 1)
  const pos = new Map<string, { x: number; y: number; w: number; cy: number }>()
  let x = 0
  layout.layers.forEach((ids, c) => {
    for (const id of ids) {
      const y = tops.get(id) ?? 0
      pos.set(id, { x, y, w: width(id), cy: y + 1 })
    }
    x += (colWidth[c] ?? 1) + gap
  })
  for (const [id, p] of pos) {
    const node = layout.nodes.get(id)
    if (!node) continue
    if (node.isDummy) {
      const c = layout.layers.findIndex(l => l.includes(id))
      grid.hline(p.x, p.x + (colWidth[c] ?? 1) - 1, p.cy)
    } else drawBox(grid, p.x, p.y, p.w, node)
  }
  for (const e of layout.edges) {
    const a = pos.get(e.from)
    const b = pos.get(e.to)
    if (!a || !b) continue
    const c = layout.layers.findIndex(l => l.includes(e.from))
    const sx = layout.nodes.get(e.from)?.isDummy ? a.x + (colWidth[c] ?? 1) - 1 : a.x + a.w
    const bus = sx + 2 + (e.label ? textWidth(e.label) + 2 : 0)
    const tx = b.x - 1
    grid.hline(sx, bus, a.cy)
    grid.vline(bus, a.cy, b.cy)
    grid.hline(bus, tx, b.cy)
    if (!layout.nodes.get(e.from)?.isDummy) grid.put(a.x + a.w - 1, a.cy, '├')
    if (e.hasArrow && !layout.nodes.get(e.to)?.isDummy) grid.put(tx, b.cy, '▶')
    if (e.label) grid.label(sx + 1, a.cy - 1, e.label)
  }
  return grid.render()
}

// ---- Sequence diagrams ----

function drawSequence(lines: string[]): string[] | null {
  const people: { id: string; name: string }[] = []
  const know = (id: string, name = id) => {
    if (!people.some(p => p.id === id)) people.push({ id, name })
  }
  type Step =
    | { kind: 'msg'; from: string; to: string; text: string; dashed: boolean }
    | { kind: 'note'; at: string; text: string }
    | { kind: 'block'; text: string }
  const steps: Step[] = []
  for (const raw of lines) {
    const s = raw.trim()
    if (!s || s.startsWith('%%') || /^(autonumber|activate|deactivate)\b/.test(s)) continue
    const who = /^(participant|actor)\s+(\S+)(?:\s+as\s+(.+))?$/.exec(s)
    if (who) {
      know(who[2] ?? '', cleanLabel(who[3] ?? who[2] ?? ''))
      continue
    }
    const msg = /^([^-\s>]+?)\s*(--?>>|--?>|--?x|--?\))([+-]?)\s*([^:]+?)\s*:\s*(.*)$/.exec(s)
    if (msg) {
      know(msg[1] ?? '')
      know(msg[4] ?? '')
      steps.push({ kind: 'msg', from: msg[1] ?? '', to: msg[4] ?? '', text: cleanLabel(msg[5] ?? ''), dashed: (msg[2] ?? '').startsWith('--') })
      continue
    }
    const note = /^note\s+(?:over|left of|right of)\s+([^,:\s]+)[^:]*:\s*(.*)$/i.exec(s)
    if (note) {
      know(note[1] ?? '')
      steps.push({ kind: 'note', at: note[1] ?? '', text: cleanLabel(note[2] ?? '') })
      continue
    }
    const block = /^(loop|alt|else|opt|par|and|critical|break|rect)\b\s*:?\s*(.*)$/i.exec(s)
    if (block) {
      steps.push({ kind: 'block', text: cleanLabel(`${(block[1] ?? '').toLowerCase()} ${block[2] ?? ''}`) })
      continue
    }
    if (/^end\b/.test(s)) {
      steps.push({ kind: 'block', text: '' })
      continue
    }
    return null
  }
  if (people.length === 0) return null
  const index = new Map(people.map((p, i) => [p.id, i]))
  // Each gap fits the longest message between its two neighbours.
  const gaps = people.slice(1).map((_, i) => {
    const over = steps.filter(
      (st): st is Extract<Step, { kind: 'msg' }> =>
        st.kind === 'msg' && Math.min(index.get(st.from) ?? 0, index.get(st.to) ?? 0) <= i && Math.max(index.get(st.from) ?? 0, index.get(st.to) ?? 0) >= i + 1,
    )
    const span = (st: Extract<Step, { kind: 'msg' }>) => Math.abs((index.get(st.from) ?? 0) - (index.get(st.to) ?? 0)) || 1
    const notes = steps.filter((st): st is Extract<Step, { kind: 'note' }> => st.kind === 'note' && index.get(st.at) === i)
    return Math.max(
      14,
      ...over.map(st => Math.ceil((textWidth(st.text) + 4) / span(st))),
      ...notes.map(st => textWidth(st.text) + 6),
      textWidth(people[i]?.name ?? '') / 2 + textWidth(people[i + 1]?.name ?? '') / 2 + 6,
    )
  })
  const first = Math.ceil((textWidth(people[0]?.name ?? '') + 4) / 2)
  const centers = [first]
  gaps.forEach(g => centers.push((centers.at(-1) ?? 0) + Math.ceil(g)))
  const grid = new Grid()
  people.forEach((p, i) => {
    const c = centers[i] ?? 0
    const w = boxWidth(p.name)
    drawBox(grid, c - Math.floor((w - 1) / 2), 0, w, { id: p.id, label: p.name, shape: 'box' })
  })
  // Blocks (alt, loop, else, end) as dashed dividers across every lifeline,
  // the way mermaid separates them; a note beside its participant's lifeline.
  // Dividers reach the right edge of the widest-reaching box.
  const right = Math.max(...people.map((p, i) => (centers[i] ?? 0) + Math.floor((boxWidth(p.name) - 1) / 2)), (centers.at(-1) ?? 0) + 2)
  let y = 3
  for (const st of steps) {
    if (st.kind === 'block') {
      for (let x = 0; x <= right; x++) grid.put(x, y, '╌')
      if (st.text) grid.write(1, y, ` ${st.text} `)
      y += 1
      continue
    }
    if (st.kind === 'note') {
      grid.label((centers[index.get(st.at) ?? 0] ?? 0) + 2, y, `‹${st.text}›`)
      y += 1
      continue
    }
    const a = centers[index.get(st.from) ?? 0] ?? 0
    const b = centers[index.get(st.to) ?? 0] ?? 0
    if (a === b) {
      grid.label(a + 2, y, `↺ ${st.text}`)
      y += 2
      continue
    }
    const [l, r] = a < b ? [a, b] : [b, a]
    grid.label(l + 2, y, cut(st.text, Math.max(0, r - l - 3))[0])
    for (let x = l + 1; x < r; x++) grid.put(x, y + 1, st.dashed ? '┄' : '─')
    grid.put(a < b ? r - 1 : l + 1, y + 1, a < b ? '▶' : '◀')
    y += 2
  }
  // Lifelines under every box, through every row the arrows left free.
  for (const c of centers) {
    for (let row = 3; row < y; row++) grid.line(c, row, UP | DOWN)
  }
  return grid.render()
}

// ---- Entry point ----

export function renderMermaid(source: string, maxWidth: number): string[] | null {
  const lines = source.split('\n').filter(l => l.trim() && !l.trim().startsWith('%%'))
  const head = (lines[0] ?? '').trim()
  let drawn: string[] | null = null
  try {
    if (/^sequenceDiagram\b/.test(head)) {
      drawn = drawSequence(lines.slice(1))
    } else {
      const kind = /^(?:graph|flowchart)\s*(TD|TB|BT|LR|RL)?\s*;?\s*$/i.exec(head)
      if (!kind) return null
      const parsed = parseFlowchart(lines.slice(1))
      if (!parsed) return null
      const layout = layer(parsed.nodes, parsed.edges)
      const isWide = /LR|RL/i.test(kind[1] ?? '')
      drawn = isWide ? drawLR(layout) : drawTD(layout)
      if (isWide && Math.max(...drawn.map(l => textWidth(l))) > maxWidth) drawn = drawTD(layout)
    }
  } catch {
    return null
  }
  if (!drawn || drawn.length === 0 || Math.max(...drawn.map(l => textWidth(l))) > maxWidth) return null
  return drawn
}
