// The index list, creating an index, and one index's mapping, settings, aliases and actions.
import { html, useEffect, useState } from './vendor/preact-htm.js'
import {
  Ask, at, Bones, Check, checkJson, connection, Empty, es, Field, go, Icon, IconButton, Json, messageOf, Note,
  patch, refresh, state, Tabs, toast, useBusy, useLoad, WindowButton
} from './lib.js'
import { Code } from './editor.js'
import { Documents } from './documents.js'
import { fieldsOf, sizeOf } from './text.js'

/** @typedef {import('./lib.js').Index} Index */

export const TONE = { green: 'ok', yellow: 'warn', red: 'bad' }
const SORTS = { name: (a, b) => a.index.localeCompare(b.index), size: (a, b) => b.size - a.size, docs: (a, b) => b.docs - a.docs }
const count = (/** @type {number} */ value, /** @type {string} */ word) => `${value.toLocaleString()} ${word}${value === 1 ? '' : 's'}`

export const Indexes = () => {
  const [creating, setCreating] = useState(false)
  const all = state.indexes
  if (!all) return state.problem ? null : html`<div class="pad"><${Bones} rows=${9} /></div>`
  if (creating) return html`<${Create} onClose=${() => setCreating(false)} />`
  const words = state.query.toLowerCase().split(/\s+/)
  const list = all
    .filter((item) => state.system || !item.index.startsWith('.'))
    .filter((item) => words.every((word) => [item.index, ...item.aliases].join(' ').toLowerCase().includes(word)))
    .sort(SORTS[state.sort])
  return html`
    <div class="tools">
      <div class="search"><${Icon} name="search" />
        <input type="search" aria-label="Search indexes" placeholder="Search indexes and aliases" value=${state.query} onInput=${(event) => patch({ query: event.target.value })} /></div>
      <div class="filters">
        ${[['name', 'Name'], ['size', 'Largest'], ['docs', 'Most documents']].map(([key, label]) => html`
          <button key=${key} aria-pressed=${String(state.sort === key)} onClick=${() => patch({ sort: key })}>${label}</button>`)}
        <button aria-pressed=${String(state.system)} onClick=${() => patch({ system: !state.system })}>System</button>
        ${!connection()?.readOnly && html`<button onClick=${() => setCreating(true)}><${Icon} name="plus" />New index</button>`}
      </div>
    </div>
    ${!list.length && html`<${Empty} icon=${all.length ? 'search' : 'database'} title=${state.query ? 'Nothing matches' : 'No indexes yet'} text=${state.query ? 'Try another word.' : 'Create one, or show system indexes.'} />`}
    <ul style="padding-bottom: 16px">${list.map((item) => html`
      <li class="item" key=${item.index}>
        <button class="hit" title=${item.index} onClick=${() => go({ name: 'index', index: item.index })}>
          <i class="dot ${TONE[item.health] ?? 'off'}" title=${item.health || item.status}></i>
          <span class="cut"><span class="name">${item.index}</span>
            <span class="sub cut" style="display: block">${item.status === 'close' ? 'Closed' : count(item.docs, 'document')}${item.aliases.length > 0 && ` · ${item.aliases.join(', ')}`}</span></span>
          <span class="small soft num">${item.status === 'close' ? '' : sizeOf(item.size)}</span>
        </button>
      </li>`)}</ul>
  `
}

const Create = ({ onClose }) => {
  const [name, setName] = useState('')
  const [body, setBody] = useState(() => JSON.stringify({
    // A replica on a single node can never be assigned.
    settings: { number_of_shards: 1, number_of_replicas: state.health?.number_of_data_nodes > 1 ? 1 : 0 },
    mappings: { properties: { title: { type: 'text' }, created: { type: 'date' } } }
  }, null, 2))
  const [busy, run] = useBusy()
  const create = () => name.trim() && run('create', async () => {
    checkJson(body)
    await es('PUT', `/${at(name.trim())}`, body)
    await refresh(true)
    toast(`Created ${name.trim()}.`)
    go({ name: 'index', index: name.trim() })
  })
  return html`<div class="pad stack">
    <h2 class="title">New index</h2>
    <${Field} label="Name" value=${name} onInput=${setName} hint="Lowercase, without spaces." />
    <div class="field"><span class="label">Settings and mappings</span><${Code} label="Settings and mappings" root="create" value=${body} onInput=${setBody} onSubmit=${create} /></div>
    <div class="actions"><button class="btn primary" disabled=${busy !== null || !name.trim()} onClick=${create}>${busy ? 'Creating…' : 'Create index'}</button>
      <button class="btn quiet" onClick=${onClose}>Cancel</button></div>
  </div>`
}

export const IndexView = (/** @type {{ item: Index }} */ { item }) => {
  const [tab, setTab] = useState('documents')
  const { index } = item
  const closed = item.status === 'close'
  const { data: mapping, error, reload } = useLoad(async () => (await es('GET', `/${at(index)}/_mapping?expand_wildcards=all`))[index].mappings, [index])
  return html`
    <div class="crumb">
      ${!state.wide && html`<button class="btn quiet" onClick=${() => go({ name: 'home' })}><${Icon} name="back" />Indexes</button>`}
      <span class="grow"></span>
      ${!state.wide && html`<${WindowButton} />`}
    </div>
    <header class="head"><h1>${index}</h1>
      <p class="small soft row" style="flex-wrap: wrap"><i class="dot ${TONE[item.health] ?? 'off'}"></i>
        ${closed ? 'Closed' : `${item.health} · ${count(item.docs, 'document')} · ${sizeOf(item.size)} · ${count(item.primaries, 'shard')}, ${count(item.replicas, 'replica')}`}</p>
    </header>
    <${Tabs} label="Index" value=${tab} onInput=${setTab} tabs=${[['documents', 'Documents'], ['mapping', 'Mapping'], ['settings', 'Settings'], ['manage', 'Manage']]} />
    <div class="body" role="tabpanel">
      ${error && html`<div class="pad"><${Note} title="Could not load the mapping" text=${error} action=${html`<div><button class="btn" onClick=${reload}>Try again</button></div>`} /></div>`}
      ${tab === 'documents' && (closed
        ? html`<${Empty} icon="lock" title="This index is closed" text="Open it in the Manage tab to search it." />`
        : mapping ? html`<${Documents} index=${index} mapping=${mapping} />` : !error && html`<div class="pad"><${Bones} /></div>`)}
      ${tab === 'mapping' && mapping && html`<${Mapping} index=${index} mapping=${mapping} onChange=${reload} />`}
      ${tab === 'settings' && html`<${Settings} index=${index} />`}
      ${tab === 'manage' && html`<${Manage} item=${item} />`}
    </div>
  `
}

const Mapping = ({ index, mapping, onChange }) => {
  const [query, setQuery] = useState('')
  const [raw, setRaw] = useState(false)
  const [adding, setAdding] = useState(/** @type {string | null} */ (null))
  const [busy, run] = useBusy()
  const fields = fieldsOf(mapping).filter((field) => `${field.path} ${field.type}`.toLowerCase().includes(query.toLowerCase()))
  const save = () => run('save', async () => {
    checkJson(adding ?? '')
    await es('PUT', `/${at(index)}/_mapping`, adding ?? '')
    toast('Mapping updated.')
    setAdding(null)
    onChange()
  })
  return html`
    <div class="tools">
      <div class="search"><${Icon} name="search" /><input type="search" aria-label="Search fields" placeholder="Search fields" value=${query} onInput=${(event) => setQuery(event.target.value)} /></div>
      <div class="filters">
        <button aria-pressed=${String(raw)} onClick=${() => setRaw(!raw)}>JSON</button>
        ${!connection()?.readOnly && adding === null && html`<button onClick=${() => setAdding('{\n  "properties": {\n    "new_field": { "type": "keyword" }\n  }\n}')}><${Icon} name="plus" />Add fields</button>`}
      </div>
      ${adding !== null && html`<div class="stack">
        <${Code} label="New fields" root="mapping" value=${adding} onInput=${setAdding} onSubmit=${save} />
        <p class="small soft">A field's type cannot change once it exists. Use Copy to a new index in the Manage tab for that.</p>
        <div class="actions"><button class="btn primary" disabled=${busy !== null} onClick=${save}>${busy ? 'Saving…' : 'Update mapping'}</button>
          <button class="btn quiet" onClick=${() => setAdding(null)}>Cancel</button></div></div>`}
    </div>
    ${raw ? html`<${Json} text=${JSON.stringify(mapping, null, 2)} />`
      : fields.length ? html`<table class="grid"><thead><tr><th>Field</th><th>Type</th></tr></thead>
          <tbody>${fields.map((field) => html`<tr key=${field.path}><td class="key">${field.path}</td><td class="soft">${field.type}</td></tr>`)}</tbody></table>`
      : html`<${Empty} icon="file" title="No fields" text=${query ? 'No field matches.' : 'Fields appear when you add them or index a document.'} />`}
  `
}

const EDITABLE = ['index.number_of_replicas', 'index.refresh_interval']
const Settings = ({ index }) => {
  const [edit, setEdit] = useState(/** @type {string | null} */ (null))
  const [busy, run] = useBusy()
  const { data, error, reload } = useLoad(async () => {
    const answer = (await es('GET', `/${at(index)}/_settings?flat_settings=true&include_defaults=true&expand_wildcards=all`))[index]
    return { set: answer.settings, defaults: answer.defaults }
  }, [index])
  const save = () => run('save', async () => {
    checkJson(edit ?? '')
    await es('PUT', `/${at(index)}/_settings`, edit ?? '')
    toast('Settings updated.')
    setEdit(null)
    reload()
    void refresh(true)
  })
  const start = () => setEdit(JSON.stringify(Object.fromEntries(EDITABLE.map((key) => [key, data?.set[key] ?? data?.defaults[key]])), null, 2))
  if (error) return html`<div class="pad"><${Note} title="Could not load the settings" text=${error} /></div>`
  if (!data) return html`<div class="pad"><${Bones} /></div>`
  return html`
    ${!connection()?.readOnly && html`<div class="tools">${edit === null
      ? html`<div><button class="btn" onClick=${start}><${Icon} name="edit" />Change settings</button></div>`
      : html`<${Code} label="Settings to change" root="settings" value=${edit} onInput=${setEdit} onSubmit=${save} />
        <p class="small soft">Only the settings listed here change. Set one to null for its default. Analysis settings need the index closed first.</p>
        <div class="actions"><button class="btn primary" disabled=${busy !== null} onClick=${save}>${busy ? 'Saving…' : 'Update settings'}</button>
          <button class="btn quiet" onClick=${() => setEdit(null)}>Cancel</button></div>`}</div>`}
    <${Json} text=${JSON.stringify(data.set, null, 2)} />
  `
}

/** Follows a background task until it ends. */
const Task = ({ id, onDone }) => {
  const [task, setTask] = useState(/** @type {any} */ (null))
  const [problem, setProblem] = useState('')
  useEffect(() => {
    let timer = 0
    let live = true
    const look = async () => {
      try {
        const next = await es('GET', `/_tasks/${at(id)}`)
        if (!live) return
        setTask(next)
        setProblem('')
        if (next.completed) return onDone()
      } catch (error) {
        if (live) setProblem(messageOf(error))
      }
      if (live) timer = window.setTimeout(look, 2000)
    }
    void look()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [id])
  const { total = 0, created = 0, updated = 0 } = task?.task.status ?? {}
  const failed = task?.error?.reason ?? task?.response?.failures?.[0]?.cause?.reason
  if (failed) return html`<${Note} title="The copy stopped" text=${failed} />`
  const done = created + updated
  return html`<${Note} tone=${task?.completed ? 'ok' : 'live'} title=${task?.completed ? 'Copy finished' : 'Copying…'}
    text=${problem || `${done.toLocaleString()} of ${total.toLocaleString()} documents.${task?.completed ? '' : ' It carries on if you leave this page; see Cluster for running tasks.'}`} />`
}

/** Settings a new index may not be given, or that would stop it being filled. */
const OWN = ['uuid', 'version', 'creation_date', 'provided_name', 'resize', 'blocks', 'history']

const Manage = (/** @type {{ item: Index }} */ { item }) => {
  const { index } = item
  const path = `/${at(index)}`
  const closed = item.status === 'close'
  const [busy, run] = useBusy()
  const [alias, setAlias] = useState('')
  const [move, setMove] = useState(false)
  const [asking, setAsking] = useState(/** @type {'close' | 'delete' | null} */ (null))
  const [typed, setTyped] = useState('')
  const [copying, setCopying] = useState(/** @type {{ name: string, body: string } | null} */ (null))
  const [task, setTask] = useState('')
  if (connection()?.readOnly) {
    return html`<div class="pad stack"><${Note} tone="off" title="This connection is read-only" text="Turn that off in the connection's settings to manage indexes." />
      <p>${item.aliases.length ? `Aliases: ${item.aliases.join(', ')}` : 'No aliases.'}</p></div>`
  }
  const act = (name, verb, method, sub, done) => html`
    <button class="btn" disabled=${busy !== null} onClick=${() => run(name, async () => {
      const answer = await es(method, `${path}/${sub}`)
      if (answer?._shards?.failed) throw new Error(`${answer._shards.failed} shards failed.`)
      toast(done)
      await refresh(true)
    })}>${busy === name ? 'Working…' : verb}</button>`
  const aliases = (actions, done) => run('alias', async () => {
    await es('POST', '/_aliases', { actions })
    toast(done)
    setAlias('')
    await refresh(true)
  })
  const addAlias = () => {
    const name = alias.trim()
    if (!name) return
    const others = move ? (state.indexes ?? []).filter((other) => other.index !== index && other.aliases.includes(name)) : []
    // One request, so searches through the alias never find it missing.
    aliases([...others.map((other) => ({ remove: { index: other.index, alias: name } })), { add: { index, alias: name } }], `${name} points here.`)
  }
  const startCopy = () => run('load', async () => {
    const [settings, mapping] = await Promise.all([es('GET', `${path}/_settings?expand_wildcards=all`), es('GET', `${path}/_mapping?expand_wildcards=all`)])
    const kept = Object.fromEntries(Object.entries(settings[index].settings.index).filter(([key]) => !OWN.includes(key)))
    setCopying({ name: `${index}-copy`, body: JSON.stringify({ settings: { index: kept }, mappings: mapping[index].mappings }, null, 2) })
  })
  const copyIndex = () => copying && run('copy', async () => {
    const name = copying.name.trim()
    checkJson(copying.body)
    await es('PUT', `/${at(name)}`, copying.body)
    // `_none` keeps the documents as they are instead of running the default pipeline again.
    const answer = await es('POST', '/_reindex?wait_for_completion=false', { source: { index }, dest: { index: name, pipeline: '_none' } })
    setTask(answer.task)
    setCopying(null)
    await refresh(true)
  })
  return html`<div class="pad">
    ${!closed && html`<section class="section"><h2>Aliases</h2>
      ${item.aliases.length > 0 && html`<ul class="lines">${item.aliases.map((name) => html`<li key=${name}><span class="grow key">${name}</span>
        <${IconButton} icon="close" label="Remove alias ${name}" tone="danger" disabled=${busy !== null} onPress=${() => aliases([{ remove: { index, alias: name } }], `Removed ${name}.`)} /></li>`)}</ul>`}
      <div class="search-row" style="align-items: end"><div class="grow"><${Field} label="Alias name" value=${alias} onInput=${setAlias} onSubmit=${addAlias} /></div>
        <button class="btn" style="height: 32px" disabled=${busy !== null || !alias.trim()} onClick=${addAlias}>Add</button></div>
      <${Check} label="Move it here from any other index" checked=${move} onInput=${setMove} />
    </section>
    <section class="section"><h2>Copy to a new index</h2>
      <p class="soft">Change a field's type or the analysis by copying the documents into an index with a new mapping.</p>
      ${task && html`<${Task} key=${task} id=${task} onDone=${() => refresh(true)} />`}
      ${copying
        ? html`<${Field} label="New index name" value=${copying.name} onInput=${(name) => setCopying({ ...copying, name })} />
          <${Code} label="Settings and mappings" root="create" value=${copying.body} onInput=${(body) => setCopying({ ...copying, body })} />
          <div class="actions"><button class="btn primary" disabled=${busy !== null || !copying.name.trim()} onClick=${copyIndex}>${busy === 'copy' ? 'Starting…' : 'Create and copy'}</button>
            <button class="btn quiet" onClick=${() => setCopying(null)}>Cancel</button></div>`
        : html`<div><button class="btn" disabled=${busy !== null} onClick=${startCopy}>Prepare a copy</button></div>`}
    </section>
    <section class="section"><h2>Maintenance</h2>
      <div class="actions">
        ${act('refresh', 'Refresh', 'POST', '_refresh', 'Recent changes are searchable.')}
        ${act('flush', 'Flush', 'POST', '_flush', 'Flushed to disk.')}
        ${act('cache', 'Clear cache', 'POST', '_cache/clear', 'Cache cleared.')}
        ${act('merge', 'Expunge deleted', 'POST', '_forcemerge?only_expunge_deletes=true', 'Space of deleted documents reclaimed.')}
      </div></section>`}
    <section class="section"><h2>${closed ? 'Open or delete' : 'Close or delete'}</h2>
      ${asking === 'close' && html`<${Ask} title="Close ${index}?" text="Searches and writes fail until you open it again. The data stays." yes="Close index" busy=${busy !== null} onNo=${() => setAsking(null)}
        onYes=${() => run('close', async () => {
          await es('POST', `${path}/_close`)
          setAsking(null)
          toast('Index closed.')
          await refresh(true)
        })} />`}
      ${asking === 'delete' && html`<${Ask} title="Delete ${index}?" text="This deletes ${closed ? 'all its documents' : count(item.docs, 'document')} on ${connection()?.name}. Only a snapshot can bring them back." yes="Delete index" busy=${busy !== null} ready=${typed === index} onNo=${() => setAsking(null)}
        onYes=${() => run('delete', async () => {
          await es('DELETE', path)
          await refresh(true)
          go({ name: 'home' })
          toast(`Deleted ${index}.`)
        })}><${Field} label="Type the index name to confirm" value=${typed} onInput=${setTyped} /><//>`}
      ${!asking && html`<div class="actions">
        ${closed ? act('open', 'Open index', 'POST', '_open', 'Index opened.') : html`<button class="btn" onClick=${() => setAsking('close')}>Close index</button>`}
        <button class="btn danger" onClick=${() => { setTyped(''); setAsking('delete') }}>Delete index</button></div>`}
    </section>
  </div>`
}
