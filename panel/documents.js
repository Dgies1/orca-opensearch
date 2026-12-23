// The Documents tab: searching an index, and reading, adding, changing and deleting its documents.
import { html, useEffect, useRef, useState } from './vendor/preact-htm.js'
import {
  Ask, at, Bones, checkJson, Choice, connection, copy, Empty, es, Field, Icon, IconButton, Json, messageOf,
  Note, refresh, send, state, toast, useBusy, useLoad
} from './lib.js'
import { Code } from './editor.js'
import { add, clauseText, parse, toQuery } from './language.js'
import { sourceOf } from './query.js'
import { Fields, Help, SearchLine } from './search.js'
import { fieldsOf, pretty, reasonOf } from './text.js'

const PAGE = 25
/** OpenSearch's default `index.max_result_window`. */
const WINDOW = 10_000

/** @param {any} source @returns {[string, unknown][]} */
const flat = (source, prefix = '') =>
  Object.entries(source ?? {}).flatMap(([key, value]) =>
    typeof value === 'object' && value !== null && !Array.isArray(value) ? flat(value, `${prefix}${key}.`) : [[prefix + key, value]]
  )
const shown = (value) => (typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value))
/** A field by its dotted path, whether the document nests it or uses the dotted name. */
const pick = (source, path) => flat(source).filter(([key]) => key === path || key.startsWith(`${path}.`)).map(([, value]) => shown(value)).join(', ')

/** What was being searched for in each index, so leaving one does not lose it. */
const kept = new Map()

export const Documents = ({ index, mapping }) => {
  const [fields] = useState(() => fieldsOf(mapping))
  const key = `${state.on} ${index}`
  const old = kept.get(key)
  const vectors = fields.filter((field) => field.type === 'knn_vector').map((field) => field.path)
  const [json, setJson] = useState(old?.json ?? false)
  const [words, setWords] = useState(old?.words ?? '')
  const [query, setQuery] = useState(old?.query ?? '{\n  "match_all": {}\n}')
  /** What the JSON was last filled with, to tell whether it was edited since. */
  const [given, setGiven] = useState(old?.given ?? '')
  const [sort, setSort] = useState(old?.sort ?? '')
  const [columns, setColumns] = useState(/** @type {string[]} */ (old?.columns ?? []))
  const [panel, setPanel] = useState(/** @type {'' | 'fields' | 'help'} */ (old?.panel ?? ''))
  const [wrong, setWrong] = useState('')
  const view = useRef(/** @type {any} */ (null))
  const [asked, setAsked] = useState(old?.asked ?? { query: /** @type {unknown} */ ({ match_all: {} }), sort: '', from: 0 })
  const [open, setOpen] = useState(/** @type {{ id: string | null, routing?: string } | null} */ (null))

  const { data, error, reload } = useLoad(async () => {
    const [field, order] = asked.sort.split(' ')
    const answer = await es('POST', `/${at(index)}/_search`, {
      from: asked.from,
      size: PAGE,
      track_total_hits: true,
      query: asked.query,
      _source: { excludes: vectors },
      ...(field && { sort: [{ [field]: { order, missing: '_last' } }] })
    }, true)
    return { ...answer.hits, took: answer.took, asked }
  }, [asked])

  const parsed = parse(words, fields)
  const made = toQuery(parsed.tree)
  const problem = parsed.problems[0]?.message ?? ''
  const search = (order = sort) => {
    try {
      if (!json && problem) return setWrong(problem)
      setAsked({ query: json ? checkJson(query) : made, sort: order, from: 0 })
    } catch (reason) {
      toast(messageOf(reason), 'bad')
    }
  }
  useEffect(() => {
    kept.set(key, { json, words, query, given, sort, columns, panel, asked })
  })
  // The search line runs by itself once typing pauses, when what it asks for really changed.
  const live = json ? '' : JSON.stringify(made)
  useEffect(() => {
    if (!problem) setWrong('')
    if (json) return
    const timer = window.setTimeout(() => {
      if (problem) setWrong(problem)
      else if (live !== JSON.stringify(asked.query)) setAsked({ query: made, sort, from: 0 })
    }, problem ? 900 : 350)
    return () => clearTimeout(timer)
  }, [live, problem, json])
  const include = (/** @type {string} */ condition) => {
    if (json) return
    setWords((now) => add(now, condition, fields))
  }
  const toggle = (/** @type {'fields' | 'help'} */ name) => setPanel(panel === name ? '' : name)
  const swap = () => {
    // Opening the JSON shows the current search, unless the JSON was edited and the search was not.
    const text = JSON.stringify(made, null, 2)
    if (!json && words.trim() && text !== given) {
      setQuery(text)
      setGiven(text)
    }
    setJson(!json)
  }
  /** A cell that holds one plain value can be searched for. */
  const cell = (/** @type {any} */ source, /** @type {string} */ path) => {
    const values = flat(source).filter(([name]) => name === path).map(([, value]) => value)
    const text = pick(source, path)
    const item = fields.find((field) => field.path === path)
    if (json || !item || values.length !== 1 || typeof values[0] === 'object' || !text || text.length > 120) return text
    return html`<button class="cell" title="Search for this value" onClick=${() => include(clauseText(sourceOf(item, fields)?.path ?? path, text))}>${text}</button>`
  }

  if (open) {
    return html`<${Document} key=${open.id ?? ''} index=${index} id=${open.id} routing=${open.routing}
      onClose=${(changed) => {
        setOpen(null)
        if (changed) {
          reload()
          void refresh(true)
        }
      }} />`
  }
  const total = data?.total?.value ?? 0
  const last = Math.min(asked.from + PAGE, total)
  const waiting = data?.asked !== asked && !error
  return html`
    <div class="tools">
      ${json
        ? html`<${Code} label="Query" root="query" index=${index} value=${query} onInput=${setQuery} onSubmit=${() => search()} />
          <div class="bar"><button class="btn primary" title="Ctrl+Enter" onClick=${() => search()}>Search</button>
            <button class="btn" onClick=${() => setQuery(pretty(query))}>Format</button>
            <span class="small soft">Type " for suggestions.</span></div>`
        : html`<div><${SearchLine} index=${index} fields=${fields} value=${words} view=${view} onInput=${setWords} onSubmit=${() => search()} />
          ${wrong && html`<p class="small wrong" role="alert">${wrong}</p>`}</div>`}
      <div class="filters">
        ${!json && html`<button aria-pressed=${String(panel === 'fields')} aria-expanded=${String(panel === 'fields')} onClick=${() => toggle('fields')}>Fields</button>
          <button aria-pressed=${String(panel === 'help')} aria-expanded=${String(panel === 'help')} onClick=${() => toggle('help')}>How to search</button>`}
        <button aria-pressed=${String(json)} onClick=${swap}>JSON</button>
        ${!connection()?.readOnly && html`<button onClick=${() => setOpen({ id: null })}><${Icon} name="plus" />New document</button>`}
      </div>
      ${!json && panel === 'help' && html`<${Help} fields=${fields} onAdd=${include} />`}
      ${!json && panel === 'fields' && html`<${Fields} index=${index} fields=${fields} query=${asked.query} columns=${columns} onColumns=${setColumns} onAdd=${include}
        canShow=${(field) => field.type !== 'knn_vector' && !isSub(field.path, mapping)} />`}
      <${Choice} label="Sort by" value=${sort} onInput=${(value) => {
        setSort(value)
        search(value)
      }} options=${[['', 'Best match'], ...fields.filter((field) => field.sortable).flatMap((field) => [
        [`${field.path} asc`, `${field.path}, ascending`], [`${field.path} desc`, `${field.path}, descending`]])]} />
    </div>
    ${error && html`<div class="pad"><${Note} title="Search failed" text=${error} /></div>`}
    ${!data && !error && html`<div class="pad"><${Bones} /></div>`}
    ${data && !error && html`
      <div class="strip small soft num" style="padding-top: 0" aria-live="polite">
        <span class="grow">${total ? `${(asked.from + 1).toLocaleString()} to ${last.toLocaleString()} of ${total.toLocaleString()}` : 'No documents'} · ${data.took} ms</span>
        <${IconButton} icon="back" label="Previous page" disabled=${waiting || !asked.from} onPress=${() => setAsked({ ...asked, from: asked.from - PAGE })} />
        <${IconButton} icon="next" label="Next page" disabled=${waiting || last >= total || asked.from + 2 * PAGE > WINDOW} onPress=${() => setAsked({ ...asked, from: asked.from + PAGE })} />
      </div>
      ${!total && html`<${Empty} icon="search" title="Nothing matches" text="Remove a condition, or open Fields to see what the index holds." />`}
      ${columns.length
        ? html`<div class="scroll"><table class="grid">
            <thead><tr><th>_id</th>${columns.map((path) => html`<th key=${path}>${path}</th>`)}</tr></thead>
            <tbody>${data.hits.map((hit) => html`<tr key=${hit._id}>
              <td><button onClick=${() => setOpen({ id: hit._id, routing: hit._routing })}>${hit._id}</button></td>
              ${columns.map((path) => html`<td key=${path}>${cell(hit._source, path)}</td>`)}
            </tr>`)}</tbody></table></div>`
        : html`<ul class="docs">${data.hits.map((hit) => html`<li key=${hit._id}>
            <button onClick=${() => setOpen({ id: hit._id, routing: hit._routing })}>
              <span class="id cut" style="display: block">${hit._id}</span>
              <span class="preview">${flat(hit._source).slice(0, 12).map(([key, value]) => html`<b>${key}</b> ${shown(value).slice(0, 160)}  `)}</span>
            </button></li>`)}</ul>`}
    `}
  `
}
/** Whether a path is a multi-field such as `title.keyword`, which documents do not hold. */
function isSub(path, mapping) {
  let field = mapping
  for (const name of path.split('.')) {
    const next = field?.properties?.[name]
    if (!next) return true
    field = next
  }
  return false
}

/** One document as its exact text, so numbers JavaScript would round survive an edit. */
const Document = ({ index, id, routing, onClose }) => {
  const [text, setText] = useState(/** @type {string | null} */ (id === null ? '{\n  \n}' : null))
  const [newId, setNewId] = useState('')
  const [asking, setAsking] = useState(false)
  const [busy, run] = useBusy()
  const route = routing ? `&routing=${at(routing)}` : ''
  const path = `/${at(index)}/_doc/${at(id ?? '')}`
  const { data, error, reload } = useLoad(async () => {
    if (id === null) return null
    // The version comes first: a change between the two reads then makes saving fail, not overwrite.
    const meta = await es('GET', `${path}?_source=false${route}`)
    const source = await send('GET', `/${at(index)}/_source/${at(id)}?${route.slice(1)}`)
    if (!source.ok) throw new Error(reasonOf(source.status, source.text))
    return { meta, source: pretty(source.text), cut: source.cut }
    // Loading a newer version under an edit would hide that someone else changed it.
  }, [id], true)
  const fixed = connection()?.readOnly || data?.cut
  const save = () =>
    run('save', async () => {
      const body = text ?? ''
      checkJson(body)
      if (id === null) {
        const name = newId.trim()
        const made = await es(name ? 'PUT' : 'POST', name ? `/${at(index)}/_create/${at(name)}?refresh=true` : `/${at(index)}/_doc?refresh=true`, body)
        toast(`Added ${made._id}.`)
        return onClose(true)
      }
      const { _seq_no: seq, _primary_term: term } = data?.meta ?? {}
      await es('PUT', `${path}?refresh=true&if_seq_no=${seq}&if_primary_term=${term}${route}`, body)
      toast('Document saved.')
      onClose(true)
    })
  const remove = () =>
    run('delete', async () => {
      const { _seq_no: seq, _primary_term: term } = data?.meta ?? {}
      await es('DELETE', `${path}?refresh=true&if_seq_no=${seq}&if_primary_term=${term}${route}`)
      toast('Document deleted.')
      onClose(true)
    })
  return html`
    <div class="fill">
      <div class="strip">
        <button class="btn quiet" style="padding: 0 8px 0 4px" disabled=${busy !== null} onClick=${() => onClose(false)}><${Icon} name="back" />${text !== null ? 'Discard' : 'Documents'}</button>
        <span class="grow"></span>
        ${text === null && data && html`
          <${IconButton} icon="copy" label="Copy document" onPress=${() => copy(data.source)} />
          ${!fixed && html`<${IconButton} icon="edit" label="Edit document" onPress=${() => setText(data.source)} />
            <${IconButton} icon="trash" label="Delete document" tone="danger" onPress=${() => setAsking(true)} />`}`}
        ${text !== null && html`<button class="btn primary" title="Ctrl+Enter" disabled=${busy !== null} onClick=${save}>${busy ? 'Saving…' : 'Save'}</button>`}
      </div>
      ${id !== null && html`<p class="key" style="padding: 0 14px 10px; overflow-wrap: anywhere">${id}${data && html`<span class="soft"> · version ${data.meta._version}</span>`}</p>`}
      ${asking && html`<div style="padding: 0 14px 12px"><${Ask} title="Delete this document?" text="This cannot be undone." yes="Delete document" busy=${busy !== null} onYes=${remove} onNo=${() => setAsking(false)} /></div>`}
      ${error && html`<div class="pad"><${Note} title="Could not load the document" text=${error} action=${html`<div><button class="btn" onClick=${reload}>Try again</button></div>`} /></div>`}
      ${data?.cut && html`<div style="padding: 0 14px 12px"><${Note} tone="warn" title="Only the start is shown" text="This document is too large to edit here." /></div>`}
      ${id === null && html`<div style="padding: 0 14px 12px"><${Field} label="ID" hint="Leave empty to let OpenSearch choose one." value=${newId} onInput=${setNewId} /></div>`}
      ${text !== null
        ? html`<${Code} label="Document" value=${text} onInput=${setText} onSubmit=${save} />`
        : data ? html`<div class="grow"><${Json} text=${data.source} /></div>` : !error && html`<div class="pad"><${Bones} /></div>`}
    </div>
  `
}
