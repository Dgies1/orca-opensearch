// Shared state, requests to the worker and small components.
import { html, useEffect, useRef, useState } from './vendor/preact-htm.js'
import { colours, reasonOf } from './text.js'

/** @typedef {import('../src/protocol').Connection} Connection */
/** @typedef {{ index: string, health: string, status: string, docs: number, size: number, primaries: number, replicas: number, aliases: string[] }} Index */
/** @typedef {{ name: 'home' } | { name: 'index', index: string } | { name: 'connection', id: string | null }} View */

export const request = orca.plugin.request

/**
 * @type {{
 *   connections: import('../src/protocol').Connections | undefined, on: string | null,
 *   indexes: Index[] | null, health: any, problem: string | null, refreshing: boolean, round: number,
 *   view: View, tab: string, query: string, system: boolean, sort: string,
 *   surface: 'panel' | 'editor' | null, wide: boolean,
 *   toast: { tone: string, text: string } | null
 * }}
 */
export const state = {
  connections: undefined,
  on: null,
  indexes: null,
  health: null,
  problem: null,
  refreshing: false,
  round: 0,
  view: { name: 'home' },
  tab: 'indexes',
  query: '',
  system: false,
  sort: 'name',
  surface: null,
  wide: false,
  toast: null
}

let redraw = () => {}
export const onChange = (/** @type {() => void} */ fn) => (redraw = fn)
export function patch(/** @type {Partial<typeof state>} */ next) {
  Object.assign(state, next)
  redraw()
}

let toastTimer = 0
export function toast(/** @type {string} */ text, tone = 'ok') {
  clearTimeout(toastTimer)
  patch({ toast: { text, tone } })
  // Errors stay until dismissed.
  if (tone !== 'bad') toastTimer = window.setTimeout(() => patch({ toast: null }), 4000)
}
export const messageOf = (error) => (error instanceof Error ? error.message : String(error))
export const fail = (error) => toast(messageOf(error), 'bad')
export const go = (/** @type {View} */ view) => patch({ view, toast: null })
/** @returns {Connection | null} */
export const connection = () => state.connections?.list.find((item) => item.id === state.on) ?? null

/** Sends one request to the chosen cluster; an HTTP error is an answer, not a throw. */
export async function send(/** @type {string} */ method, /** @type {string} */ path, body = '', brief = false) {
  const on = state.on
  if (!on) throw new Error('Connect to a cluster first.')
  const pieces = []
  for (let at = 0; at < body.length; ) {
    let end = Math.min(at + 4000, body.length)
    // Keep surrogate pairs whole.
    if (end < body.length && /[\ud800-\udbff]/.test(body[end - 1])) end--
    pieces.push(body.slice(at, end))
    at = end
  }
  const answer = await request('call', { on, method, path, body: pieces, brief }, { timeoutMs: 60_000 })
  return { ...answer, text: answer.text.join(''), ok: answer.status < 400 }
}

/** As `send`, but throws OpenSearch's reason when it refuses, and parses the answer. */
export async function es(/** @type {string} */ method, /** @type {string} */ path, /** @type {unknown} */ body = '', brief = false) {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  const answer = await send(method, path, text, brief)
  if (!answer.ok) throw new Error(reasonOf(answer.status, answer.text))
  if (answer.cut) throw new Error('The answer is too large to show here.')
  return answer.text ? JSON.parse(answer.text) : null
}
export const at = encodeURIComponent

let running = /** @type {Promise<void> | null} */ (null)
/** One refresh at a time; `fresh` waits for the current one, whose answer may predate a change. */
export async function refresh(fresh = false) {
  if (running) {
    await running
    if (!fresh) return
  }
  running ??= load().finally(() => (running = null))
  return running
}
async function load() {
  const from = state.on
  if (!from) return
  patch({ refreshing: true })
  try {
    const [rows, aliases, health] = await Promise.all([
      es('GET', '/_cat/indices?format=json&bytes=b&expand_wildcards=all&h=index,health,status,docs.count,store.size,pri,rep'),
      es('GET', '/_cat/aliases?format=json&expand_wildcards=all&h=alias,index'),
      es('GET', '/_cluster/health')
    ])
    if (state.on !== from) return
    const indexes = rows.map((row) => ({
      index: row.index,
      health: row.health ?? '',
      status: row.status,
      docs: Number(row['docs.count'] ?? 0),
      size: Number(row['store.size'] ?? 0),
      primaries: Number(row.pri),
      replicas: Number(row.rep),
      aliases: aliases.filter((item) => item.index === row.index).map((item) => item.alias)
    }))
    patch({ indexes, health, problem: null })
  } catch (error) {
    if (state.on === from) patch({ problem: messageOf(error) })
  } finally {
    patch({ refreshing: false })
  }
}

/** Shows another cluster; nothing of the last one stays on screen. */
export function use(/** @type {string | null} */ id) {
  patch({ on: id, indexes: null, health: null, problem: null, view: { name: 'home' }, toast: null })
  void refresh(true)
}

/** Runs one change at a time and reports a failure. */
export function useBusy() {
  const [busy, setBusy] = useState(/** @type {string | null} */ (null))
  const locked = useRef(false)
  const run = async (/** @type {string} */ name, /** @type {() => Promise<void>} */ work) => {
    if (locked.current) return
    locked.current = true
    setBusy(name)
    try {
      await work()
    } catch (error) {
      fail(error)
    } finally {
      locked.current = false
      setBusy(null)
    }
  }
  return /** @type {const} */ ([busy, run])
}

/**
 * Loads data for a view, again whenever `deps` change; late answers are dropped.
 * The header's Refresh loads it again too, unless it is `pinned`.
 * @template T @param {() => Promise<T>} load @param {readonly unknown[]} deps
 */
export function useLoad(load, deps, pinned = false) {
  const [data, setData] = useState(/** @type {T | null} */ (null))
  const [error, setError] = useState(/** @type {string | null} */ (null))
  const [round, setRound] = useState(0)
  useEffect(() => {
    let live = true
    load().then(
      (value) => live && (setData(value), setError(null)),
      (reason) => live && setError(messageOf(reason))
    )
    return () => {
      live = false
    }
  }, [...deps, round, pinned ? 0 : state.round])
  return { data, error, reload: () => setRound((value) => value + 1) }
}

export async function copy(/** @type {string} */ text) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // The frame may not have clipboard access; a selection copy still works after a click.
    const area = document.createElement('textarea')
    area.value = text
    document.body.append(area)
    area.select()
    const copied = document.execCommand('copy')
    area.remove()
    if (!copied) return toast('Could not copy.', 'bad')
  }
  toast('Copied.')
}

// --- Components ----------------------------------------------------------------------------------

const PATHS = {
  database: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14M20 20l-4-4',
  refresh: 'M20 11a8 8 0 0 0-14-4.5L4 8.5M4 4v4.5h4.5M4 13a8 8 0 0 0 14 4.5l2-2M20 20v-4.5h-4.5',
  plus: 'M12 5v14M5 12h14',
  down: 'M6 9l6 6 6-6',
  back: 'M15 6l-6 6 6 6',
  next: 'M9 6l6 6-6 6',
  close: 'M6 6l12 12M18 6L6 18',
  play: 'M7 5l11 7-11 7z',
  expand: 'M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  edit: 'M4 20h4L19 9l-4-4L4 16z',
  gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5'
}
export const Icon = ({ name }) =>
  html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d=${PATHS[name]} /></svg>`

export const IconButton = ({ icon, label, onPress, disabled = false, tone = '' }) => html`
  <button class="ibtn ${tone}" title=${label} aria-label=${label} disabled=${disabled} onClick=${onPress}>
    <${Icon} name=${icon} />
  </button>
`
/** Opens what the sidebar shows in its own Orca window. */
export const WindowButton = () => state.surface === 'panel' && html`
  <${IconButton} icon="expand" label="Open in a new window" onPress=${async () => {
    const { view } = state
    try {
      await request('window.open', { view: view.name === 'index' ? view : { name: 'home' } })
    } catch (error) {
      fail(error)
    }
  }} />
`
export const Note = ({ title, text, tone = 'bad', action = null }) => html`
  <div class="note ${tone}" role=${tone === 'bad' ? 'alert' : 'status'}>
    <div><b>${title}</b>${text && html`<p>${text}</p>`}</div>
    ${action}
  </div>
`
export const Bones = ({ rows = 5 }) => html`
  <div class="stack" role="status" aria-label="Loading">
    ${Array.from({ length: rows }, (_, index) => html`<span class="bone" style="width:${[82, 64, 74, 52][index % 4]}%"></span>`)}
  </div>
`
export const Empty = ({ icon, title, text, children }) => html`
  <div class="empty">
    <${Icon} name=${icon} />
    <h2 class="title">${title}</h2>
    <p>${text}</p>
    ${children}
  </div>
`

const onEnter = (submit) => (event) => {
  if (event.key === 'Enter' && !event.isComposing) submit?.()
}
export const Field = ({ label, hint = '', value, onInput, type = 'text', placeholder = '', onSubmit = null, multiline = false }) => html`
  <label class="field">
    <span class="label">${label}</span>
    ${multiline
      ? html`<textarea value=${value} placeholder=${placeholder} spellcheck=${false} onInput=${(event) => onInput(event.target.value)}></textarea>`
      : html`<input
          type=${type}
          value=${value}
          placeholder=${placeholder}
          spellcheck=${false}
          autocomplete="off"
          onInput=${(event) => onInput(event.target.value)}
          onKeyDown=${onEnter(onSubmit)}
        />`}
    ${hint && html`<span class="hint">${hint}</span>`}
  </label>
`
/** `options` are `[value, label]` pairs. */
export const Choice = ({ label, value, options, onInput, hint = '' }) => html`
  <label class="field">
    <span class="label">${label}</span>
    <span class="select">
      <select onChange=${(event) => onInput(event.target.value)}>
        ${options.map(([key, text]) => html`<option key=${key} value=${key} selected=${key === value}>${text}</option>`)}
      </select>
      <${Icon} name="down" />
    </span>
    ${hint && html`<span class="hint">${hint}</span>`}
  </label>
`
export const Check = ({ label, checked, onInput }) => html`
  <label class="check">
    <input type="checkbox" checked=${checked} onChange=${(event) => onInput(event.target.checked)} />
    <span>${label}</span>
  </label>
`
export const Tabs = ({ label, tabs, value, onInput }) => html`
  <div class="nav" role="tablist" aria-label=${label}>
    ${tabs.map(([key, text]) => html`
      <button key=${key} role="tab" aria-selected=${String(key === value)} onClick=${() => onInput(key)}>${text}</button>
    `)}
  </div>
`
/** A question in place of the controls that raised it. */
export const Ask = ({ title, text, yes, onYes, onNo, busy, tone = 'bad', children = null, ready = true }) => html`
  <div class="ask ${tone}" role="group" aria-label=${title}>
    <div><b>${title}</b><p>${text}</p></div>
    ${children}
    <div class="actions">
      <button class="btn danger" disabled=${busy || !ready} onClick=${onYes}>${busy ? 'Working…' : yes}</button>
      <button class="btn quiet" disabled=${busy} onClick=${onNo}>Cancel</button>
    </div>
  </div>
`
/** Coloured, read-only JSON. Very long text stays plain to keep scrolling quick. */
export const Json = ({ text }) => html`
  <pre class="json" tabindex="0">${text.length > 150_000 ? text : colours(text).map(([kind, part]) => (kind ? html`<span class=${kind}>${part}</span>` : part))}</pre>
`
/** Throws a readable message when `text` is not a JSON object. */
export function checkJson(/** @type {string} */ text) {
  let value
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new Error(`This is not valid JSON. ${messageOf(error)}`)
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Enter a JSON object, { … }.')
  return value
}
