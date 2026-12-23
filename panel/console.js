// The Console tab: requests written as in Dashboards' Dev Tools, run one at a time.
import { html, useEffect, useRef, useState } from './vendor/preact-htm.js'
import { Ask, connection, copy, IconButton, Json, messageOf, Note, send, toast } from './lib.js'
import { Code } from './editor.js'
import { dangerOf, pretty, requestAt } from './text.js'

const KEY = 'console'
const START = `# Put the cursor in a request and press Ctrl+Enter.
GET /_cat/indices?v&s=store.size:desc

GET /_cluster/health

GET /my-index/_search
{
  "query": { "match_all": {} }
}
`
/** Kept between visits to the tab; storage keeps it between sessions. */
let draft = /** @type {string | null} */ (null)
let saving = 0
function keep(/** @type {string} */ text) {
  draft = text
  clearTimeout(saving)
  // In pieces, as Orca refuses long strings.
  saving = window.setTimeout(() => orca.storage.set(KEY, text.match(/[\s\S]{1,4000}/gu) ?? []).catch((error) => toast(`The console text was not saved. ${messageOf(error)}`, 'bad')), 250)
}

export const Console = () => {
  const [text, setText] = useState(draft)
  const [result, setResult] = useState(/** @type {any} */ (null))
  const [asking, setAsking] = useState(/** @type {any} */ (null))
  const [busy, setBusy] = useState(false)
  const view = useRef(/** @type {any} */ (null))
  useEffect(() => {
    if (draft !== null) return
    orca.storage.get(KEY).then(
      (saved) => setText((draft = Array.isArray(saved) && saved.length ? saved.join('') : START)),
      () => setText((draft = START))
    )
  }, [])
  const run = async (item) => {
    setAsking(null)
    setBusy(true)
    const title = `${item.method} ${item.path}`
    try {
      const answer = await send(item.method, item.path, item.body)
      setResult({ ...answer, title, on: connection()?.name, text: /^\s*[{[]/.test(answer.text) ? pretty(answer.text) : answer.text })
    } catch (error) {
      setResult({ title, problem: messageOf(error) })
    } finally {
      setBusy(false)
    }
  }
  const submit = () => {
    if (busy) return
    const item = requestAt(view.current?.state.doc.toString() ?? '', view.current?.state.selection.main.head ?? 0)
    if (!item) return toast('Write a request first, such as GET /_cat/indices?v.', 'bad')
    const danger = connection()?.readOnly ? null : dangerOf(item.method, item.path)
    if (danger) setAsking({ item, danger })
    else void run(item)
  }
  if (text === null) return null
  return html`<div class="console">
    <div class="fill">
      <div class="strip"><button class="btn primary" disabled=${busy} onClick=${submit}><span>${busy ? 'Running…' : 'Run'}</span></button>
        <span class="small soft grow">Runs the marked request (Ctrl+Enter). Ctrl+Space suggests.</span></div>
      ${asking && html`<div style="padding: 0 14px 10px"><${Ask} title="${asking.item.method} ${asking.item.path}" text="${asking.danger} It runs on ${connection()?.name}." yes="Run it" busy=${busy} onYes=${() => run(asking.item)} onNo=${() => setAsking(null)} /></div>`}
      <${Code} label="Requests" console view=${view} value=${text} onSubmit=${submit} onInput=${(value) => {
        setText(value)
        keep(value)
      }} />
    </div>
    <div class="fill" aria-live="polite">
      ${!result && html`<p class="pad soft">Answers appear here.</p>`}
      ${result?.problem && html`<div class="pad"><${Note} title=${result.title} text=${result.problem} /></div>`}
      ${result && !result.problem && html`
        <div class="strip"><span class="state ${result.ok ? 'ok' : 'bad'} num">${result.status}</span>
          <span class="small soft grow cut" title=${result.title}>${result.ms} ms · ${result.on} · ${result.title}</span>
          <${IconButton} icon="copy" label="Copy answer" onPress=${() => copy(result.text)} /></div>
        ${result.cut && html`<div style="padding: 0 14px 10px"><${Note} tone="warn" title="Only the start is shown" text="The answer is over 900 KB. Ask for fewer documents, or leave fields out with _source." /></div>`}
        <div class="grow"><${Json} text=${result.text} /></div>`}
    </div>
  </div>`
}
