// The search line, the list of fields beside it, and the help for both.
import {
  acceptCompletion, autocompletion, completionKeymap, Decoration, defaultKeymap, EditorState, EditorView, history, historyKeymap, keymap,
  moveCompletionSelection, pickedCompletion, placeholder as hint, Prec, startCompletion, ViewPlugin
} from './vendor/codemirror.js'
import { html, useEffect, useRef, useState } from './vendor/preact-htm.js'
import { theme, useEditor } from './editor.js'
import { around, clauseText, fieldText, operatorsFor, parse, placeIn, quote, toQuery } from './language.js'
import { Bones, Icon, IconButton } from './lib.js'
import { kindOf, sourceOf } from './query.js'
import { valuesAnywhere, valuesFor } from './suggest.js'

/** @typedef {import('./query.js').Item} Item */

const FIELDS = { name: 'Fields', rank: 0 }
const VALUES = { name: 'Values', rank: 1 }
const listed = (/** @type {Item[]} */ fields) => fields.filter((item) => !/^(object|nested)$/.test(item.type))

/** Colours each condition as one piece, and marks what is wrong. */
const painted = (/** @type {{ current: { fields: Item[] } }} */ latest) => ViewPlugin.fromClass(class {
  constructor(view) {
    this.decorations = this.paint(view)
  }
  update(update) {
    if (update.docChanged) this.decorations = this.paint(update.view)
  }
  paint({ state }) {
    const { clauses, words, keywords, problems } = parse(state.doc.toString(), latest.current.fields)
    const marks = []
    const mark = (from, to, name) => to > from && marks.push(Decoration.mark({ class: name }).range(from, to))
    for (const { from, to, nameTo, opTo, values } of clauses) {
      mark(from, to, 'q-clause')
      mark(from, nameTo, 'q-field')
      mark(nameTo, opTo, 'q-operator')
      for (const value of values) mark(value.from, value.to, 'q-value')
    }
    for (const { from, to } of words) mark(from, to, 'q-words')
    for (const { from, to } of keywords) mark(from, to, 'q-keyword')
    for (const { from, to } of problems) mark(from, to, 'q-wrong')
    return Decoration.set(marks, true)
  }
}, { decorations: (plugin) => plugin.decorations })

/** Writes a choice over what the cursor is in; `more` opens the next suggestions. */
const write = (text, from, to, more) => (view, completion) => {
  const after = view.state.sliceDoc(to, to + 1)
  const insert = text.endsWith(' ') && after === ' ' ? text.slice(0, -1) : text.endsWith(' ') && after === ')' ? text.trimEnd() : text
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + insert.length + (insert !== text && after === ' ' ? 1 : 0) },
    annotations: pickedCompletion.of({ ...completion, more }),
    userEvent: 'input.complete',
    scrollIntoView: true
  })
}
const wait = (/** @type {number} */ ms) => new Promise((done) => setTimeout(done, ms))

/** One line to search with. Enter searches unless a suggestion is chosen; Tab takes the first one. */
export const SearchLine = ({ index, fields, value, onInput, onSubmit, view }) => {
  const latest = useRef(/** @type {any} */ (null))
  latest.current = { index, fields, onSubmit }
  const example = listed(fields).find((item) => item.values && kindOf(item.type) === 'keyword') ?? listed(fields)[0]
  const read = (context) => {
    const text = context.state.doc.toString()
    const parsed = parse(text, latest.current.fields)
    return { place: placeIn(parsed, text, context.pos, latest.current.fields), filter: () => toQuery(around(parsed.tree, context.pos)) }
  }

  const known = async (context) => {
    const { place, filter } = read(context)
    const { from, to, item } = place
    const { index, fields } = latest.current
    if (place.kind === 'start') {
      // An empty place offers fields only when asked, so a finished search is not covered.
      if (!place.typed && !context.explicit) return null
      return { from, options: listed(fields).map((one) => ({ label: one.path, detail: one.type, section: FIELDS, apply: write(fieldText(one), from, to, true) })) }
    }
    if (!item) return null
    if (place.kind === 'operator') {
      return {
        from,
        filter: false,
        options: operatorsFor(item).map(([op, detail]) => ({
          label: op, detail, apply: write(`${op} `, op === ':' ? from - (/\s$/.test(context.state.sliceDoc(0, from)) ? 1 : 0) : from, to, true)
        }))
      }
    }
    if (place.typed && !context.explicit) await wait(130)
    if (context.aborted) return null
    const found = await valuesFor(index, item, fields, place.typed, filter())
    const options = found.map(({ value, note }) => ({ label: value, detail: note, apply: write(`${quote(value)} `, from, to, false) }))
    if (!place.typed) options.push({ label: '*', detail: 'any value', apply: write('* ', from, to, false) })
    return { from, filter: false, options }
  }
  /** A bare word may be a value whose field is not known. */
  const elsewhere = async (context) => {
    const { place, filter } = read(context)
    if (place.kind !== 'start' || place.typed.length < 2) return null
    await wait(130)
    if (context.aborted) return null
    const { index, fields } = latest.current
    const found = await valuesAnywhere(index, fields, place.typed, filter())
    return found.length ? {
      from: place.from,
      filter: false,
      options: found.map(({ path, value, note }) => ({ label: value, detail: `${path} · ${note}`, section: VALUES, apply: write(`${clauseText(path, value)} `, place.from, place.to, false) }))
    } : null
  }

  const box = useEditor({
    value, onInput, view,
    extend: () => [
      Prec.highest(keymap.of([
        { key: 'Tab', run: (editor) => acceptCompletion(editor) || (moveCompletionSelection(true)(editor) && acceptCompletion(editor)) },
        { key: 'Enter', run: (editor) => acceptCompletion(editor) || (latest.current.onSubmit(), true) }
      ])),
      history(), theme, painted(latest), EditorView.lineWrapping,
      hint(example ? `Search for words, or ${clauseText(example.path, '')
        .replace(/""$/, '…')}` : 'Search for words'),
      // Pasted lines become one.
      EditorState.transactionFilter.of((change) => {
        if (change.newDoc.lines < 2) return change
        const text = change.newDoc.toString().replace(/\s*\n\s*/g, ' ')
        return { changes: { from: 0, to: change.startState.doc.length, insert: text }, selection: { anchor: Math.min(change.newSelection.main.head, text.length) } }
      }),
      autocompletion({ override: [known, elsewhere], icons: false, selectOnOpen: false, activateOnCompletion: (option) => option.more === true, activateOnTypingDelay: 60 }),
      keymap.of([...completionKeymap, ...historyKeymap, ...defaultKeymap]),
      EditorView.contentAttributes.of({ 'aria-label': 'Search documents', 'aria-multiline': 'false' }),
      EditorView.domEventHandlers({
        click: (_, editor) => {
          if (!editor.state.doc.length) startCompletion(editor)
        }
      })
    ]
  })
  return html`<div class="line">
    <${Icon} name="search" /><div class="line-text" ref=${box}></div>
    ${value && html`<${IconButton} icon="close" label="Clear search" onPress=${() => {
      onInput('')
      view.current?.focus()
    }} />`}
  </div>`
}

/** Examples with this index's own fields; choosing one adds it to the search. */
export const Help = ({ fields, onAdd }) => {
  const all = listed(fields)
  const first = (/** @type {string} */ kind) => all.find((item) => kindOf(item.type) === kind && !item.nested)?.path
  const [text, word, number, date] = ['text', 'keyword', 'number', 'date'].map(first)
  const field = word ?? text ?? all[0]?.path ?? 'field'
  const rows = [
    ['cast iron', 'Both words, in any field'],
    ['"cast iron"', 'The exact phrase'],
    [`${text ?? field}: iron`, 'A word in one field'],
    [`${field}: (red or blue)`, 'Any of several values'],
    [`${field}: re*`, 'Starts with; *re* finds it anywhere'],
    ...(number ? [[`${number} >= 10`, 'Compare; also 10..20 for a range']] : []),
    ...(date ? [[`${date} >= now-7d`, 'The last 7 days; also 2024-01-31']] : []),
    [`${field}: *`, 'Has any value'],
    [`not ${field}: red`, 'Leave these out; -word works too'],
    [`(${field}: red or ${field}: blue) iron`, 'Group with brackets; a space means and']
  ]
  return html`<dl class="help">${rows.map(([example, meaning]) => html`<div key=${example}>
    <dt><button title="Add to the search" onClick=${() => onAdd(example)}>${example}</button></dt><dd>${meaning}</dd></div>`)}</dl>`
}

const DATES = [['now-1d', 'Last 24 hours'], ['now-7d', 'Last 7 days'], ['now-30d', 'Last 30 days'], ['now-1y', 'Last year']]
const Values = ({ index, item, fields, query, onAdd }) => {
  const [found, setFound] = useState(/** @type {{ value: string, note: string, count: number }[] | null} */ (null))
  const date = kindOf(item.type) === 'date'
  const none = !date && !sourceOf(item, fields)
  const key = JSON.stringify(query)
  useEffect(() => {
    if (date || none) return
    let live = true
    valuesFor(index, item, fields, '', query).then((list) => live && setFound(list))
    return () => {
      live = false
    }
  }, [key])
  const most = Math.max(1, ...(found ?? []).map((one) => one.count))
  // Suggestions for text come from its keyword sub-field, so the condition names that.
  const path = sourceOf(item, fields)?.path ?? item.path
  return html`<div class="values">
    ${date && html`<div class="filters">${DATES.map(([value, text]) => html`<button key=${value} onClick=${() => onAdd(`${clauseText(item.path, value, '>=')}`)}>${text}</button>`)}</div>`}
    ${none && html`<p class="small soft">${kindOf(item.type) === 'text' ? `Its values cannot be listed. Type ${item.path}: and a word to search it.` : 'Its values cannot be listed.'}</p>`}
    ${!date && !none && !found && html`<${Bones} rows=${3} />`}
    ${found && !found.length && html`<p class="small soft">No values in these results.</p>`}
    ${found?.map(({ value, note, count }) => html`<div class="value-row" key=${value}>
      <button class="value-pick" title=${`Only ${value}`} onClick=${() => onAdd(clauseText(path, value))}>
        <i style=${`width: ${(100 * count) / most}%`}></i><span class="cut">${value}</span><span class="soft num">${note}</span></button>
      <button class="value-not" title=${`Leave out ${value}`} aria-label=${`Leave out ${value}`} onClick=${() => onAdd(`not ${clauseText(path, value)}`)}>not</button></div>`)}
    <div class="filters"><button onClick=${() => onAdd(`${fieldText(item).trim().replace(/:$/, '')}: *`)}>Has a value</button>
      <button onClick=${() => onAdd(`not ${fieldText(item).trim().replace(/:$/, '')}: *`)}>Has none</button></div>
  </div>`
}

/** Every field; opening one shows its commonest values in the current results. */
export const Fields = ({ index, fields, query, columns, canShow, onColumns, onAdd }) => {
  const [open, setOpen] = useState('')
  const [sought, setSought] = useState('')
  const [all] = useState(() => listed(fields))
  const list = all.filter((item) => item.path.toLowerCase().includes(sought.trim().toLowerCase()))
  return html`<div class="fields" role="group" aria-label="Fields">
    ${all.length > 10 && html`<input type="search" aria-label="Find a field" placeholder="Find a field" value=${sought} onInput=${(event) => setSought(event.target.value)} />`}
    <ul>${list.map((item) => html`<li key=${item.path}>
      <div class="field-row"><button class="field-open" aria-expanded=${String(open === item.path)} onClick=${() => setOpen(open === item.path ? '' : item.path)}>
        <${Icon} name="next" /><span class="cut">${item.path}</span><span class="soft small">${item.type}</span></button>
        ${canShow(item) && html`<button class="field-column" aria-pressed=${String(columns.includes(item.path))} title="Show as a column"
          onClick=${() => onColumns(columns.includes(item.path) ? columns.filter((one) => one !== item.path) : [...columns, item.path])}>column</button>`}</div>
      ${open === item.path && html`<${Values} index=${index} item=${item} fields=${fields} query=${query} onAdd=${onAdd} />`}
    </li>`)}</ul>
    ${!list.length && html`<p class="small soft">No field matches.</p>`}
  </div>`
}
