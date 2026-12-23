// The code editor, on CodeMirror, with suggestions for queries and console requests.
import {
  acceptCompletion, autocompletion, bracketMatching, closeBrackets, closeBracketsKeymap, completionKeymap, Decoration, defaultKeymap,
  EditorView, HighlightStyle, history, historyKeymap, indentOnInput, indentWithTab, json, jsonParseLinter, keymap, linter, pickedCompletion,
  placeholder as hint, Prec, StreamLanguage, syntaxHighlighting, tags, ViewPlugin
} from './vendor/codemirror.js'
import { html, useEffect, useRef, useState } from './vendor/preact-htm.js'
import { isRaw, optionsAt, placeAt, requestOptions, rootOf } from './complete.js'
import { state } from './lib.js'
import { fieldsFor, valuesFor } from './suggest.js'
import { requestAt } from './text.js'

export const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '12px', backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.55', overflow: 'auto' },
  '.cm-content': { padding: '8px 0', caretColor: 'var(--live)' },
  '.cm-line': { padding: '0 12px' },
  '.cm-placeholder': { color: 'var(--muted)' },
  '&.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--fill)', outline: '1px solid var(--line)' },
  '.cm-running': { boxShadow: 'inset 2px 0 var(--live)', backgroundColor: 'var(--hover)' },
  '.cm-tooltip': { backgroundColor: 'var(--orca-popover, var(--bg))', color: 'var(--orca-popover-foreground, var(--fg))', border: '1px solid var(--line)', borderRadius: 'var(--radius)', boxShadow: '0 6px 20px rgb(0 0 0 / 0.28)', overflow: 'hidden' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { fontFamily: 'var(--mono)', maxHeight: '240px', padding: '4px' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { display: 'flex', gap: '16px', padding: '4px 7px', borderRadius: '5px', lineHeight: '1.4' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--fill)', color: 'inherit' },
  '.cm-completionLabel': { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis' },
  '.cm-completionMatchedText': { textDecoration: 'none', fontWeight: '700', color: 'var(--live)' },
  '.cm-completionDetail': { marginLeft: '0', fontStyle: 'normal', color: 'var(--muted)' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > completion-section': { display: 'block', padding: '5px 7px 3px', border: '0', opacity: '1', color: 'var(--muted)', fontFamily: 'var(--orca-font-sans, system-ui, sans-serif)', fontSize: '11px' },
  '.cm-diagnostic': { padding: '6px 10px', fontFamily: 'var(--orca-font-sans, system-ui, sans-serif)' }
})
const colours = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.propertyName, color: 'var(--key)' },
  { tag: tags.string, color: 'var(--ok)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--warn)' },
  { tag: tags.keyword, color: 'var(--live)', fontWeight: '600' },
  { tag: tags.comment, color: 'var(--muted)' }
]))

const requests = StreamLanguage.define({
  startState: () => ({ quoted: false, depth: 0 }),
  token(stream, at) {
    if (at.quoted) {
      if (stream.skipTo('"""')) {
        stream.match('"""')
        at.quoted = false
      } else stream.skipToEnd()
      return 'string'
    }
    if (stream.sol()) {
      if (stream.match(/^\s*(#|\/\/).*/)) return 'comment'
      if (stream.match(/^\s*(GET|HEAD|POST|PUT|PATCH|DELETE)(?=\s)/i)) {
        at.depth = 0
        return 'keyword'
      }
      if (stream.match(/^\s+$/)) return null
    }
    if (stream.eatSpace()) return null
    if (stream.match('"""')) {
      at.quoted = true
      return 'string'
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return stream.match(/^\s*:/, false) ? 'propertyName' : 'string'
    if (stream.match(/^(true|false|null)\b/)) return 'bool'
    if (stream.match(/^-?\d[\d.eE+-]*/)) return 'number'
    if (!stream.match(/^[^\s"{}[\],:]+/)) {
      const char = stream.next()
      if (char === '{' || char === '[') at.depth++
      else if (char === '}' || char === ']') at.depth = Math.max(0, at.depth - 1)
    }
    return null
  },
  indent: (at, after, context) => (at.quoted ? null : Math.max(0, at.depth - (/^\s*[}\]]/.test(after) ? 1 : 0)) * context.unit),
  languageData: { closeBrackets: { brackets: ['{', '[', '"'] } }
})

/** Marks the request that Run would send. */
const running = ViewPlugin.fromClass(class {
  constructor(view) {
    this.decorations = this.mark(view)
  }
  update(update) {
    if (update.docChanged || update.selectionSet) this.decorations = this.mark(update.view)
  }
  mark({ state: { doc, selection } }) {
    const item = requestAt(doc.toString(), selection.main.head)
    if (!item) return Decoration.none
    const lines = []
    for (let line = item.from; line <= item.to; line++) lines.push(Decoration.line({ class: 'cm-running' }).range(doc.line(line + 1).from))
    return Decoration.set(lines)
  }
}, { decorations: (plugin) => plugin.decorations })

/** Puts text in place of what was typed; `more` asks for the next suggestions at once. */
const put = (/** @type {string} */ insert, more = false) => (view, completion, from, to) =>
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + insert.length },
    annotations: pickedCompletion.of({ ...completion, more }),
    userEvent: 'input.complete',
    scrollIntoView: true
  })
/** An option inside JSON: adds the quotes, colon and value it needs, and reuses those already there. */
const jsonOption = (place, option, item = /** @type {import('./query.js').Item | undefined} */ (undefined)) => ({
  label: option.label,
  detail: option.detail,
  apply(view, completion, from, to) {
    const { doc } = view.state
    const line = doc.lineAt(to)
    const after = doc.sliceString(to, line.to)
    const start = from - (place.quoted ? 1 : 0)
    const rest = place.quoted ? (/^[^"]*"/.exec(after)?.[0].length ?? 0) : 0
    const name = JSON.stringify(option.label)
    if (place.role === 'value') return put(isRaw(option.label, item) ? option.label : name)(view, completion, start, to + rest)
    if (/^\s*:/.test(after.slice(rest))) return put(name)(view, completion, start, to + rest)
    const indent = /^\s*/.exec(line.text)?.[0] ?? ''
    // Names may hold a |, which marks the cursor only in the part after them.
    const text = `${name}: ${option.insert.replace(/\n/g, `\n${indent}`)}`
    const cursor = text.indexOf('|', name.length)
    view.dispatch({
      changes: { from: start, to: to + rest, insert: text.slice(0, cursor) + text.slice(cursor + 1) },
      selection: { anchor: start + cursor },
      annotations: pickedCompletion.of({ ...completion, more: /"\|"/.test(option.insert) || option.insert === '|' }),
      userEvent: 'input.complete',
      scrollIntoView: true
    })
  }
})

/** Suggestions in a JSON body that starts at `offset`. */
async function inJson(context, offset, root, index) {
  const place = placeAt(context.state.sliceDoc(offset, context.pos))
  if (!place || (place.role === 'key' && !place.quoted && !place.typed && !context.explicit)) return null
  const fields = index ? await fieldsFor(index) : []
  const { options, want, field } = optionsAt(place, root, fields)
  let list = options.map((option) => jsonOption(place, option))
  let filter = true
  if (want === 'index') list = (state.indexes ?? []).map((item) => jsonOption(place, { label: item.index, detail: '', insert: '' }))
  const item = fields.find((one) => one.path === field)
  if (want === 'value' && item) {
    if (!context.explicit) await new Promise((done) => setTimeout(done, 150))
    if (context.aborted) return null
    list = (await valuesFor(index, item, fields, place.typed)).map(({ value, note }) => jsonOption(place, { label: value, detail: note, insert: '' }, item))
    filter = false
  }
  return list.length ? { from: offset + place.from, options: list, filter } : null
}

function inConsole(context) {
  const { doc } = context.state
  const line = doc.lineAt(context.pos)
  const before = line.text.slice(0, context.pos - line.from)
  const item = requestAt(doc.toString(), context.pos)
  const number = line.number - 1
  const inBody = item && number > item.from && number <= item.to
  if (inBody && !/^\s*[a-z]+$/i.test(before)) return body(context, item)
  // A line with only letters may start a new request, or a bare word in a body.
  if (inBody) {
    const place = placeAt(context.state.sliceDoc(doc.line(item.from + 2).from, context.pos))
    if (place && (place.path.length || place.role === 'key')) return body(context, item)
  }
  if (/^\s*(#|\/\/)/.test(before) || (!before.trim() && !context.explicit)) return null
  const found = requestOptions(before, state.indexes ?? [])
  if (!found) return null
  return {
    from: line.from + found.from,
    options: found.options.map(({ label, detail, more }) => ({
      label,
      detail,
      apply: put(`${label}${detail ? '/' : more ? ' ' : ''}`, more)
    }))
  }
}
function body(context, item) {
  const root = rootOf(item.method, item.path)
  const first = decode(item.path.replace(/^\/+/, '').split(/[/?]/)[0])
  return root && inJson(context, context.state.doc.line(item.from + 2).from, root, first[0] === '_' ? '' : first)
}
function decode(/** @type {string} */ text) {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/**
 * Mounts an editor in an element and keeps its text and `value` the same. Returns a ref for the element.
 * `extend` gives its extensions once; it should read changing props through a ref.
 */
export function useEditor({ value, onInput, view = /** @type {any} */ (null), extend }) {
  const box = useRef(/** @type {HTMLElement | null} */ (null))
  const own = useRef(/** @type {any} */ (null))
  const text = useRef(value)
  // What was typed since the caller last caught up. Its older echoes must not overwrite newer typing.
  const [sent] = useState(() => new Set())
  const input = useRef(onInput)
  input.current = onInput
  useEffect(() => {
    const editor = new EditorView({
      doc: value,
      parent: box.current,
      extensions: [
        ...extend(),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return
          text.current = update.state.doc.toString()
          sent.add(text.current)
          input.current(text.current)
        })
      ]
    })
    own.current = editor
    if (view) view.current = editor
    return () => editor.destroy()
  }, [])
  useEffect(() => {
    if (value === text.current) return sent.clear()
    if (!own.current || sent.has(value)) return
    text.current = value
    own.current.dispatch({ changes: { from: 0, to: own.current.state.doc.length, insert: value }, selection: { anchor: value.length } })
  }, [value])
  return box
}

/**
 * A code editor. Ctrl or Cmd with Enter submits; Escape then Tab leaves it.
 * `root` names what the JSON is (see complete.js) and `index` where its fields come from; `console` is for requests.
 */
export const Code = ({ label, value, onInput, onSubmit = /** @type {(() => void) | null} */ (null), view = /** @type {any} */ (null), root = '', index = '', console = false, placeholder = '' }) => {
  const latest = useRef(/** @type {any} */ (null))
  latest.current = { onSubmit, root, index }
  const source = console ? inConsole : (context) => (latest.current.root ? inJson(context, 0, latest.current.root, latest.current.index) : null)
  const box = useEditor({
    value, onInput, view,
    extend: () => [
      Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => (latest.current.onSubmit?.(), true) }, { key: 'Tab', run: acceptCompletion }])),
      history(), bracketMatching(), closeBrackets(), indentOnInput(), theme, colours, hint(placeholder),
      console ? [requests, running] : [json(), linter(jsonParseLinter())],
      autocompletion({ override: [source], icons: false, activateOnCompletion: (option) => option.more === true, activateOnTypingDelay: 60 }),
      keymap.of([...closeBracketsKeymap, ...completionKeymap, ...historyKeymap, indentWithTab, ...defaultKeymap]),
      EditorView.contentAttributes.of({ 'aria-label': label, 'aria-multiline': 'true' })
    ]
  })
  return html`<div class="code" ref=${box}></div>`
}
