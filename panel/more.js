// Templates, pipelines and lifecycle policies; snapshots; and the cluster's own state.
import { html, useEffect, useState } from './vendor/preact-htm.js'
import {
  Ask, at, Bones, Check, checkJson, Choice, connection, Empty, es, Field, Icon, IconButton, Note,
  refresh, send, state, toast, useBusy, useLoad
} from './lib.js'
import { Code } from './editor.js'
import { TONE } from './indexes.js'
import { reasonOf, sizeOf } from './text.js'

const mapped = (answer) => Object.entries(answer ?? {}).map(([name, body]) => ({ name, body }))
/** Named JSON objects, each kind listed, saved and deleted the same way. */
const KINDS = {
  templates: {
    label: 'Index templates', path: '/_index_template', parse: (answer) => answer.index_templates.map((item) => ({ name: item.name, body: item.index_template })),
    sample: { index_patterns: ['logs-*'], template: { settings: { number_of_replicas: 0 }, mappings: { properties: {} } } }
  },
  components: {
    label: 'Component templates', path: '/_component_template', parse: (answer) => answer.component_templates.map((item) => ({ name: item.name, body: item.component_template })),
    sample: { template: { mappings: { properties: {} } } }
  },
  ingest: {
    label: 'Ingest pipelines', path: '/_ingest/pipeline', parse: mapped,
    sample: { description: '', processors: [{ set: { field: 'indexed_at', value: '{{_ingest.timestamp}}' } }] }
  },
  search: {
    label: 'Search pipelines', path: '/_search/pipeline', parse: mapped,
    sample: { request_processors: [{ filter_query: { query: { term: { visible: true } } } }] }
  },
  policies: {
    label: 'Lifecycle policies', path: '/_plugins/_ism/policies',
    parse: (answer) => answer.policies.map((item) => ({
      name: item._id,
      body: { policy: { description: item.policy.description, default_state: item.policy.default_state, states: item.policy.states, ism_template: item.policy.ism_template ?? undefined, error_notification: item.policy.error_notification ?? undefined } },
      version: `?if_seq_no=${item._seq_no}&if_primary_term=${item._primary_term}`
    })),
    sample: { policy: { description: '', default_state: 'hot', states: [{ name: 'hot', actions: [], transitions: [{ state_name: 'delete', conditions: { min_index_age: '90d' } }] }, { name: 'delete', actions: [{ delete: {} }], transitions: [] }], ism_template: [{ index_patterns: ['logs-*'], priority: 1 }] } }
  }
}

export const Objects = () => {
  const [kind, setKind] = useState('templates')
  const [edit, setEdit] = useState(/** @type {{ name: string, body: string, isNew: boolean, version: string } | null} */ (null))
  const [asking, setAsking] = useState(false)
  const [busy, run] = useBusy()
  const { label, path, parse, sample } = KINDS[kind]
  const { data: found, error, reload } = useLoad(async () => {
    const answer = await send('GET', path)
    // With none defined, OpenSearch answers 404 to some of these.
    if (answer.status === 404) return { kind, list: [] }
    if (!answer.ok) throw new Error(reasonOf(answer.status, answer.text))
    if (answer.cut) throw new Error('There are too many to show here. Use the Console.')
    return { kind, list: parse(JSON.parse(answer.text)) }
  }, [kind])
  const data = found?.kind === kind ? found.list : null
  const fixed = connection()?.readOnly
  const save = () => edit && run('save', async () => {
    const name = edit.name.trim()
    checkJson(edit.body)
    if (edit.isNew && data?.some((item) => item.name === name)) throw new Error(`${name} already exists.`)
    await es('PUT', `${path}/${at(name)}${edit.version}`, edit.body)
    toast(`Saved ${name}.`)
    setEdit(null)
    reload()
  })
  if (edit) {
    return html`<div class="pad stack">
      <div><button class="btn quiet" style="padding: 0 8px 0 4px; margin-left: -8px" onClick=${() => { setEdit(null); setAsking(false) }}><${Icon} name="back" />${label}</button></div>
      ${edit.isNew ? html`<${Field} label="Name" value=${edit.name} onInput=${(name) => setEdit({ ...edit, name })} />` : html`<h2 class="title" style="overflow-wrap: anywhere">${edit.name}</h2>`}
      <${Code} label="Definition" value=${edit.body} onInput=${(body) => setEdit({ ...edit, body })} onSubmit=${() => !fixed && save()} />
      ${asking && html`<${Ask} title="Delete ${edit.name}?" text="Indexes that rely on it are not deleted, but may stop accepting documents." yes="Delete" busy=${busy !== null} onNo=${() => setAsking(false)}
        onYes=${() => run('delete', async () => {
          await es('DELETE', `${path}/${at(edit.name)}`)
          toast(`Deleted ${edit.name}.`)
          setEdit(null)
          setAsking(false)
          reload()
        })} />`}
      ${!fixed && !asking && html`<div class="actions"><button class="btn primary" disabled=${busy !== null || !edit.name.trim()} onClick=${save}>${busy ? 'Saving…' : 'Save'}</button>
        ${!edit.isNew && html`<button class="btn danger" onClick=${() => setAsking(true)}>Delete</button>`}</div>`}
    </div>`
  }
  return html`<div class="pad stack">
    <${Choice} label="Show" value=${kind} onInput=${setKind} options=${Object.entries(KINDS).map(([key, value]) => [key, value.label])} />
    ${!fixed && html`<div><button class="btn" onClick=${() => setEdit({ name: '', body: JSON.stringify(sample, null, 2), isNew: true, version: '' })}><${Icon} name="plus" />New</button></div>`}
    ${error ? html`<${Note} title="Could not load these" text=${error} />`
      : !data ? html`<${Bones} />`
      : !data.length ? html`<${Empty} icon="file" title="None yet" text="This cluster has no ${label.toLowerCase()}." />`
      : html`<ul class="lines">${data.map((item) => html`<li key=${item.name}>
          <button class="grow key link" style="overflow-wrap: anywhere" onClick=${() => setEdit({ name: item.name, body: JSON.stringify(item.body, null, 2), isNew: false, version: item.version ?? '' })}>${item.name}</button></li>`)}</ul>`}
  </div>`
}

const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')

export const Snapshots = () => {
  const [chosen, setRepo] = useState('')
  const [open, setOpen] = useState('')
  const [making, setMaking] = useState(/** @type {{ name: string, indices: string[] } | null} */ (null))
  const [busy, run] = useBusy()
  const repos = useLoad(() => es('GET', '/_snapshot').then(mapped), [])
  const repo = chosen || repos.data?.[0]?.name || ''
  const readonly = connection()?.readOnly || String(repos.data?.find((item) => item.name === repo)?.body.settings?.readonly) === 'true'
  const { data: found, error, reload } = useLoad(async () => {
    if (!repo) return null
    const rows = await es('GET', `/_cat/snapshots/${at(repo)}?format=json&h=id,status,start_epoch,duration,indices,failed_shards`)
    return { repo, list: rows.sort((a, b) => Number(b.start_epoch) - Number(a.start_epoch)) }
  }, [repo])
  const data = found?.repo === repo ? found.list : null
  const running = data?.some((item) => item.status === 'IN_PROGRESS')
  useEffect(() => {
    if (!running) return
    const timer = setTimeout(reload, 3000)
    return () => clearTimeout(timer)
  }, [found])
  if (repos.error) return html`<div class="pad"><${Note} title="Could not load repositories" text=${repos.error} /></div>`
  if (!repos.data) return html`<div class="pad"><${Bones} /></div>`
  if (!repos.data.length) return html`<${Empty} icon="database" title="No snapshot repository" text="Register one in the Console with PUT /_snapshot/name." />`
  const names = (state.indexes ?? []).filter((item) => !item.index.startsWith('.')).map((item) => item.index)
  const create = () => making && run('create', async () => {
    await es('PUT', `/_snapshot/${at(repo)}/${at(making.name.trim())}`, { indices: making.indices.join(','), include_global_state: false })
    toast('Snapshot started.')
    setMaking(null)
    reload()
  })
  return html`<div class="pad stack">
    <${Choice} label="Repository" value=${repo} onInput=${(value) => { setRepo(value); setOpen(''); setMaking(null) }} options=${repos.data.map((item) => [item.name, item.name])} />
    <div class="actions">${!readonly && !making && html`<button class="btn" onClick=${() => setMaking({ name: `snapshot-${stamp()}`, indices: [] })}><${Icon} name="plus" />New snapshot</button>`}</div>
    ${making && html`<div class="stack"><${Field} label="Name" value=${making.name} onInput=${(name) => setMaking({ ...making, name })} />
      <${Picks} label="Indexes to include" names=${names} value=${making.indices} onInput=${(indices) => setMaking({ ...making, indices })} />
      <div class="actions"><button class="btn primary" disabled=${busy !== null || !making.name.trim() || !making.indices.length} onClick=${create}>Take snapshot</button>
        <button class="btn quiet" onClick=${() => setMaking(null)}>Cancel</button></div></div>`}
    ${error ? html`<${Note} title="Could not load snapshots" text=${error} />` : !data ? html`<${Bones} />`
      : !data.length ? html`<${Empty} icon="database" title="No snapshots" text="Take one to be able to restore indexes later." />`
      : html`<ul class="lines">${data.map((item) => html`<li key=${item.id} class=${open === item.id ? 'open' : ''}>
          <button class="row grow" aria-expanded=${String(open === item.id)} onClick=${() => setOpen(open === item.id ? '' : item.id)}>
            <i class="dot ${{ SUCCESS: 'ok', PARTIAL: 'warn', IN_PROGRESS: 'live' }[item.status] ?? 'bad'}" title=${item.status}></i>
            <span class="grow"><span class="key" style="overflow-wrap: anywhere">${item.id}</span>
              <span class="small soft" style="display: block">${new Date(Number(item.start_epoch) * 1000).toLocaleString(orca.locale, { dateStyle: 'medium', timeStyle: 'short' })} · ${item.indices} ${item.indices === '1' ? 'index' : 'indexes'} · ${item.status === 'IN_PROGRESS' ? 'running' : item.duration}</span></span>
          </button>
          ${open === item.id && html`<${Snapshot} repo=${repo} id=${item.id} readonly=${readonly} onGone=${() => { setOpen(''); reload() }} />`}
        </li>`)}</ul>`}
  </div>`
}

const Picks = ({ label, names, value, onInput }) => html`<div class="field"><span class="label">${label}</span>
  <div class="picks" role="group" aria-label=${label}>
    <${Check} label="All ${names.length}" checked=${names.length > 0 && value.length === names.length} onInput=${(on) => onInput(on ? names : [])} />
    ${names.map((name) => html`<${Check} key=${name} label=${name} checked=${value.includes(name)} onInput=${(on) => onInput(on ? [...value, name] : value.filter((item) => item !== name))} />`)}
  </div></div>`

const Snapshot = ({ repo, id, readonly, onGone }) => {
  const [indices, setIndices] = useState(/** @type {string[]} */ ([]))
  const [prefix, setPrefix] = useState('restored-')
  const [asking, setAsking] = useState(false)
  const [busy, run] = useBusy()
  const path = `/_snapshot/${at(repo)}/${at(id)}`
  const { data, error } = useLoad(async () => (await es('GET', path)).snapshots[0], [path])
  if (error) return html`<${Note} title="Could not load the snapshot" text=${error} />`
  if (!data) return html`<${Bones} rows=${2} />`
  const restore = () => run('restore', async () => {
    await es('POST', `${path}/_restore`, {
      indices: indices.join(','), include_global_state: false, include_aliases: false,
      ...(prefix && { rename_pattern: '(.+)', rename_replacement: `${prefix.replace(/[\\$]/g, '\\$&')}$1` })
    })
    toast('Restore started.')
    setIndices([])
    await refresh(true)
  })
  return html`<div class="stack">
    ${data.failures?.length > 0 && html`<${Note} tone="warn" title="${data.failures.length} shards failed" text=${data.failures[0].reason} />`}
    ${connection()?.readOnly ? html`<p class="value">${data.indices.join(', ')}</p>` : html`
      <${Picks} label="Indexes to restore" names=${data.indices} value=${indices} onInput=${setIndices} />
      <${Field} label="Put this before each name" value=${prefix} onInput=${setPrefix}
        hint=${prefix ? 'The current indexes are not touched. Aliases are not restored.' : 'Without it, a closed index with the same name is overwritten. An open one makes the restore fail.'} />
      <div class="actions"><button class="btn" disabled=${busy !== null || !indices.length} onClick=${restore}>${busy === 'restore' ? 'Starting…' : 'Restore'}</button>
        ${!readonly && html`<button class="btn danger" disabled=${busy !== null} onClick=${() => setAsking(true)}>Delete snapshot</button>`}</div>`}
    ${asking && html`<${Ask} title="Delete ${id}?" text="This backup cannot be brought back." yes="Delete snapshot" busy=${busy !== null} onNo=${() => setAsking(false)}
      onYes=${() => run('delete', async () => {
        await es('DELETE', path)
        toast('Snapshot deleted.')
        onGone()
      })} />`}
  </div>`
}

const Facts = ({ items }) => html`<dl class="facts" style="margin: 0">${items.map(([name, value]) => html`<div key=${name}><dt>${name}</dt><dd>${value}</dd></div>`)}</dl>`

export const Cluster = () => {
  const [busy, run] = useBusy()
  const { data, error, reload } = useLoad(async () => {
    const [info, nodes, tasks] = await Promise.all([
      es('GET', '/'),
      es('GET', '/_nodes/stats/os,fs,jvm?filter_path=nodes.*.name,nodes.*.roles,nodes.*.os.cpu.percent,nodes.*.fs.total,nodes.*.jvm.mem.heap_used_percent'),
      es('GET', '/_tasks?detailed=true&actions=*reindex,*byquery,*forcemerge,*snapshot/create,*snapshot/restore')
    ])
    return {
      info, nodes: Object.values(nodes.nodes ?? {}),
      tasks: Object.values(tasks.nodes ?? {}).flatMap((node) => Object.values(node.tasks)).filter((task) => !task.parent_task_id)
    }
  }, [state.health])
  const health = state.health
  if (error) return html`<div class="pad"><${Note} title="Could not load the cluster" text=${error} action=${html`<div><button class="btn" onClick=${reload}>Try again</button></div>`} /></div>`
  if (!data || !health) return html`<div class="pad"><${Bones} /></div>`
  const lone = health.number_of_data_nodes === 1 && health.unassigned_shards > 0 && health.status === 'yellow'
  return html`<div class="pad">
    <section class="section"><h2 class="row"><i class="dot ${TONE[health.status] ?? 'off'}"></i>${health.cluster_name} is ${health.status}</h2>
      ${lone && html`<p class="soft">Unassigned shards here are replicas with nowhere to go, because there is one data node. Setting an index's replicas to 0 clears its warning.</p>`}
      <${Facts} items=${[['Version', data.info.version.number], ['Nodes', health.number_of_nodes], ['Shards', health.active_shards], ['Unassigned', health.unassigned_shards], ['Pending tasks', health.number_of_pending_tasks]]} />
    </section>
    ${data.nodes.map((node) => html`<section class="section" key=${node.name}><h2>${node.name}</h2>
      <${Facts} items=${[['CPU', `${node.os?.cpu?.percent ?? '?'}%`], ['Heap', `${node.jvm?.mem?.heap_used_percent ?? '?'}%`], ['Disk free', node.fs ? `${sizeOf(node.fs.total.available_in_bytes)} of ${sizeOf(node.fs.total.total_in_bytes)}` : '?']]} />
      <p class="small soft">${node.roles?.join(', ')}</p></section>`)}
    <section class="section"><h2>Running tasks</h2>
      ${!data.tasks.length && html`<p class="soft">No copies, bulk changes or snapshots are running.</p>`}
      <ul class="lines">${data.tasks.map((task) => html`<li key=${task.id}><div class="grow">
        <span class="key">${task.action.split('/').slice(-1)[0]}</span>
        <span class="small soft" style="display: block; overflow-wrap: anywhere">${Math.round(task.running_time_in_nanos / 1e9)} s${task.status?.total > 0 && ` · ${((task.status.created ?? 0) + (task.status.updated ?? 0) + (task.status.deleted ?? 0)).toLocaleString()} of ${task.status.total.toLocaleString()}`} · ${(task.description ?? '').slice(0, 160)}</span></div>
        ${task.cancellable && !connection()?.readOnly && html`<${IconButton} icon="close" label="Cancel task" tone="danger" disabled=${busy !== null} onPress=${() => run('cancel', async () => {
          await es('POST', `/_tasks/${at(`${task.node}:${task.id}`)}/_cancel`)
          toast('Cancelling the task.')
          reload()
        })} />`}</li>`)}</ul>
    </section>
  </div>`
}
