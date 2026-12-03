// A reply's markdown as one self-contained HTML page: no scripts, no network,
// light and dark by the system's setting, a table of contents beside the text.
// Mermaid diagrams are drawn with the same renderer as the terminal.

import { renderMermaid } from './mermaid'

const escape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const slug = (s: string, used: Set<string>) => {
  const base = s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section'
  let id = base
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`
  used.add(id)
  return id
}

// Inline markdown: code spans first, so nothing inside them is touched.
function inline(text: string): string {
  const parts = text.split(/(`+[^`]*`+)/)
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return `<code>${escape(part.replace(/^`+|`+$/g, ''))}</code>`
      return escape(part)
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, href: string) =>
          /^(https?:|file:|mailto:|#)/.test(href) ? `<a href="${href}">${label}</a>` : label,
        )
        .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2">$2</a>')
        .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_, a?: string, b?: string) => `<strong>${a ?? b}</strong>`)
        .replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)/g, '$1<em>$2</em>')
        .replace(/~~(.+?)~~/g, '<del>$1</del>')
    })
    .join('')
}

const CALLOUT = /^\s*(?:\[!(note|tip|important|warning|caution)\]|\*\*(note|tip|important|warning|caution)\*\*:?)\s*/i

export function toHtml(markdown: string, title: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  const toc: { level: number; text: string; id: string }[] = []
  const used = new Set<string>()
  let i = 0
  const isBlank = (l: string | undefined) => !l || !l.trim()
  const startsBlock = (l: string) =>
    /^ {0,3}(#{1,6}\s|```|~~~|>|[-*+]\s|\d+[.)]\s|\|)/.test(l) || /^ {0,3}([-*_])( ?\1){2,}\s*$/.test(l)

  while (i < lines.length) {
    const line = lines[i] ?? ''
    if (isBlank(line)) {
      i++
      continue
    }
    const fence = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)(.*)$/.exec(line)
    if (fence) {
      const mark = fence[1] ?? '```'
      const lang = (fence[2] ?? '').toLowerCase()
      const body: string[] = []
      for (i++; i < lines.length && !new RegExp(`^ {0,3}\\${mark[0]}{${mark.length},}\\s*$`).test(lines[i] ?? ''); i++) {
        body.push(lines[i] ?? '')
      }
      i++
      const source = body.join('\n')
      const drawing = lang === 'mermaid' ? renderMermaid(source, 200) : null
      const head = [lang, (fence[3] ?? '').trim()].filter(Boolean).join(' · ')
      out.push(
        `<figure class="code">${head ? `<figcaption>${escape(head)}</figcaption>` : ''}<pre${
          lang === 'diff' || lang === 'patch' ? ' class="diff"' : ''
        }><code>${
          drawing
            ? escape(drawing.join('\n'))
            : lang === 'diff' || lang === 'patch'
              ? source
                  .split('\n')
                  .map(l => `<span class="${l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : l.startsWith('@@') ? 'hunk' : ''}">${escape(l)}</span>`)
                  .join('\n')
              : escape(source)
        }</code></pre></figure>`,
      )
      continue
    }
    const heading = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (heading) {
      const level = (heading[1] ?? '#').length
      const text = heading[2] ?? ''
      const id = slug(text.replace(/[`*_]/g, ''), used)
      if (level <= 3) toc.push({ level, text: text.replace(/[`*_]/g, ''), id })
      out.push(`<h${level} id="${id}">${inline(text)}</h${level}>`)
      i++
      continue
    }
    if (/^ {0,3}([-*_])( ?\1){2,}\s*$/.test(line)) {
      out.push('<hr>')
      i++
      continue
    }
    if (/^ {0,3}>/.test(line)) {
      const body: string[] = []
      while (i < lines.length && /^ {0,3}>/.test(lines[i] ?? '')) body.push((lines[i++] ?? '').replace(/^ {0,3}>\s?/, ''))
      const callout = CALLOUT.exec(body[0] ?? '')
      if (callout) {
        const tone = (callout[1] ?? callout[2] ?? 'note').toLowerCase()
        body[0] = (body[0] ?? '').replace(CALLOUT, '')
        out.push(`<aside class="callout ${tone}"><strong>${tone[0]?.toUpperCase()}${tone.slice(1)}</strong>${toHtml(body.join('\n'), '').replace(/^[\s\S]*<main>|<\/main>[\s\S]*$/g, '')}</aside>`)
      } else {
        out.push(`<blockquote>${toHtml(body.join('\n'), '').replace(/^[\s\S]*<main>|<\/main>[\s\S]*$/g, '')}</blockquote>`)
      }
      continue
    }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? '')) {
      const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())
      const head = cells(line)
      i += 2
      const rows: string[][] = []
      while (i < lines.length && /^\s*\|/.test(lines[i] ?? '')) rows.push(cells(lines[i++] ?? ''))
      out.push(
        `<div class="table"><table><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows
          .map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table></div>`,
      )
      continue
    }
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line)
    if (item) {
      // A list and its nested lists, by indentation.
      const stack: { indent: number; tag: string }[] = []
      const html: string[] = []
      while (i < lines.length) {
        const l = lines[i] ?? ''
        const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(l)
        if (!m) {
          if (isBlank(l) && /^(\s*)([-*+]|\d+[.)])\s+/.test(lines[i + 1] ?? '')) {
            i++
            continue
          }
          if (!isBlank(l) && /^\s{2,}\S/.test(l) && html.length) {
            html[html.length - 1] += ` ${inline(l.trim())}`
            i++
            continue
          }
          break
        }
        const indent = (m[1] ?? '').length
        const tag = /\d/.test(m[2] ?? '') ? 'ol' : 'ul'
        while (stack.length && indent < (stack.at(-1)?.indent ?? 0)) html.push(`</li></${stack.pop()?.tag}>`)
        if (!stack.length || indent > (stack.at(-1)?.indent ?? 0)) {
          stack.push({ indent, tag })
          html.push(`<${tag}>`)
        } else {
          html.push('</li>')
        }
        const task = /^\[([ xX])\]\s+(.*)$/.exec(m[3] ?? '')
        html.push(task ? `<li class="task"><input type="checkbox" disabled${task[1] === ' ' ? '' : ' checked'}> ${inline(task[2] ?? '')}` : `<li>${inline(m[3] ?? '')}`)
        i++
      }
      while (stack.length) html.push(`</li></${stack.pop()?.tag}>`)
      out.push(html.join(''))
      continue
    }
    const para: string[] = []
    while (i < lines.length && !isBlank(lines[i]) && !(para.length && startsBlock(lines[i] ?? ''))) para.push(lines[i++] ?? '')
    out.push(`<p>${inline(para.join('\n')).replace(/\n/g, ' ')}</p>`)
  }

  const nav = toc.length >= 2
    ? `<nav><div class="toc-title">Contents</div>${toc.map(t => `<a class="l${t.level}" href="#${t.id}">${escape(t.text)}</a>`).join('')}</nav>`
    : ''
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>
:root{--bg:#fbfbfa;--fg:#1f2328;--muted:#6b7280;--rule:#e5e7eb;--code-bg:#f3f4f6;--accent:#c2663f;--link:#2563eb;--add:#e6ffec;--del:#ffebe9}
@media (prefers-color-scheme:dark){:root{--bg:#16181d;--fg:#e6e6e6;--muted:#9aa0a6;--rule:#2b2f36;--code-bg:#1f232a;--accent:#e08a5e;--link:#7aa2f7;--add:#12301c;--del:#3b1717}}
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,system-ui,sans-serif}
.wrap{display:grid;grid-template-columns:minmax(0,1fr) min(760px,100%) minmax(0,1fr);gap:0 40px;padding:48px 24px 96px}
main{grid-column:2}nav{grid-column:3;position:sticky;top:48px;align-self:start;font-size:13px;max-width:240px}
@media (max-width:1180px){.wrap{grid-template-columns:minmax(0,760px);justify-content:center}nav{display:none}}
nav a{display:block;color:var(--muted);text-decoration:none;padding:2px 0}nav a:hover{color:var(--fg)}nav a.l3{padding-left:12px}nav a.l1{font-weight:600}
.toc-title{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin-bottom:8px}
h1,h2,h3,h4{line-height:1.3;margin:2em 0 .6em;scroll-margin-top:24px}h1{font-size:1.9em;margin-top:0;color:var(--accent)}
h2{font-size:1.4em;padding-bottom:.25em;border-bottom:1px solid var(--rule)}h3{font-size:1.15em}h4{font-size:1em;color:var(--muted)}
a{color:var(--link)}p,ul,ol{margin:.8em 0}li{margin:.25em 0}li.task{list-style:none;margin-left:-1.3em}
code{font:.88em ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:var(--code-bg);padding:.12em .35em;border-radius:4px}
figure.code{margin:1.2em 0;border:1px solid var(--rule);border-radius:8px;overflow:hidden}
figcaption{font:12px ui-monospace,Menlo,monospace;color:var(--muted);padding:6px 14px;border-bottom:1px solid var(--rule);background:var(--code-bg)}
pre{margin:0;padding:14px 16px;overflow:auto;background:var(--code-bg);line-height:1.5}pre code{background:none;padding:0;font-size:13.5px}
pre.diff .add{background:var(--add);display:inline-block;width:100%}pre.diff .del{background:var(--del);display:inline-block;width:100%}pre.diff .hunk{color:var(--muted)}
blockquote{margin:1em 0;padding:.2em 1em;border-left:3px solid var(--rule);color:var(--muted)}
aside.callout{margin:1.2em 0;padding:.7em 1em;border-left:3px solid var(--link);background:var(--code-bg);border-radius:0 6px 6px 0}
aside.callout>strong{display:block;font-size:.85em;text-transform:uppercase;letter-spacing:.05em}
aside.warning,aside.caution{border-color:#d97706}aside.important{border-color:var(--accent)}aside.tip{border-color:#16a34a}
aside.callout p:first-of-type{margin-top:.3em}
.table{overflow:auto;margin:1em 0}table{border-collapse:collapse;font-size:.95em}th,td{border:1px solid var(--rule);padding:6px 12px;text-align:left}th{background:var(--code-bg)}
hr{border:0;border-top:1px solid var(--rule);margin:2em 0}
</style></head>
<body><div class="wrap"><main>
${out.join('\n')}
</main>${nav}</div></body></html>`
}
