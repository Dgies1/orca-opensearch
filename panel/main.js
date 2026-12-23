// The panel's frame: connections, sections and moving between views.
import { html, render, useEffect, useState } from './vendor/preact-htm.js'
import {
  Ask, Bones, Check, connection, Empty, fail, Field, go, Icon, IconButton, messageOf, Note, onChange, patch, refresh,
  request, state, Tabs, toast, use, useBusy, WindowButton
} from './lib.js'
import { Console } from './console.js'
import { Indexes, IndexView } from './indexes.js'
import { Cluster, Objects, Snapshots } from './more.js'

const REFRESH_MS = 60_000

const ConnectionForm = (/** @type {{ id: string | null }} */ { id }) => {
  const old = state.connections?.list.find((item) => item.id === id) ?? null
  const first = !state.connections?.list.length
  const [name, setName] = useState(old?.name ?? '')
  const [url, setUrl] = useState(old?.url ?? '')
  const [username, setUsername] = useState(old?.username ?? '')
  const [password, setPassword] = useState('')
  const [readOnly, setReadOnly] = useState(old?.readOnly ?? false)
  const [insecure, setInsecure] = useState(old?.insecure ?? false)
  const [asking, setAsking] = useState(false)
  const [busy, run] = useBusy()
  const save = () => url.trim() && run('save', async () => {
    const connections = await request('connection.save', { id, name, url, username, password: password || null, readOnly, insecure })
    patch({ connections })
    use(connections.active)
  })
  return html`<div class="body pad stack" style="gap: 16px; padding-top: ${first ? 24 : 14}px; align-content: start; max-width: 560px">
    ${!first && html`<div><button class="btn quiet" style="padding: 0 8px 0 4px; margin-left: -8px" onClick=${() => go({ name: 'home' })}><${Icon} name="back" />Back</button></div>`}
    <div><h1 class="title" style="font-size: 17px">${old ? 'Edit connection' : first ? 'Connect to OpenSearch' : 'Add a cluster'}</h1>
      ${first && html`<p class="soft">Browse and change your indexes without leaving Orca.</p>`}</div>
    <${Field} label="Cluster address" placeholder="https://search.example.com:9200" value=${url} onInput=${setUrl} onSubmit=${save}
      hint=${/^\s*http:/i.test(url) && username ? 'Over http:// the password is sent unencrypted.' : 'The address of OpenSearch itself, not of Dashboards.'} />
    <${Field} label="Name" placeholder="Production" value=${name} onInput=${setName} onSubmit=${save} />
    <div class="pair"><${Field} label="Username" value=${username} onInput=${setUsername} onSubmit=${save} hint="Leave empty if it needs no sign-in." />
      <${Field} label="Password" type="password" value=${password} onInput=${setPassword} onSubmit=${save} hint=${old?.username ? 'Leave empty to keep the saved one.' : ''} /></div>
    <${Check} label="Read-only: refuse anything that changes this cluster" checked=${readOnly} onInput=${setReadOnly} />
    ${!/^\s*http:/i.test(url) && html`<${Check} label="Accept a self-signed certificate" checked=${insecure} onInput=${setInsecure} />`}
    <div class="actions"><button class="btn primary" disabled=${busy !== null || !url.trim()} onClick=${save}>${busy === 'save' ? 'Connecting…' : old ? 'Save' : 'Connect'}</button>
      ${old && !asking && html`<button class="btn danger" onClick=${() => setAsking(true)}>Remove</button>`}</div>
    ${asking && old && html`<${Ask} title="Remove ${old.name}?" text="Orca forgets the address and password. Nothing changes in the cluster." yes="Remove" busy=${busy !== null} onNo=${() => setAsking(false)}
      onYes=${() => run('remove', async () => {
        const connections = await request('connection.delete', { id: old.id })
        patch({ connections })
        use(connections.active)
      })} />`}
  </div>`
}

const SECTIONS = [['indexes', 'Indexes'], ['console', 'Console'], ['objects', 'Templates'], ['snapshots', 'Snapshots'], ['cluster', 'Cluster']]
const SECTION = { indexes: Indexes, console: Console, objects: Objects, snapshots: Snapshots, cluster: Cluster }

const Top = () => html`
  <header class="top">
    <span class="select grow"><select aria-label="Cluster" onChange=${(event) => {
      const id = event.target.value
      use(id)
      request('connection.select', { id }).catch(fail)
    }}>${state.connections?.list.map((item) => html`<option key=${item.id} value=${item.id} selected=${item.id === state.on}>${item.name}${item.readOnly && ' (read-only)'}</option>`)}</select><${Icon} name="down" /></span>
    <${IconButton} icon="refresh" label="Refresh" tone=${state.refreshing ? 'spin' : ''} onPress=${() => {
      patch({ round: state.round + 1 })
      void refresh(true)
    }} />
    <${IconButton} icon="gear" label="Edit connection" onPress=${() => go({ name: 'connection', id: state.on })} />
    <${IconButton} icon="plus" label="Add a cluster" onPress=${() => go({ name: 'connection', id: null })} />
    <${WindowButton} />
  </header>`

const Problem = () => state.problem && html`<div class="pad"><${Note} title="Could not refresh" text=${state.problem}
  action=${html`<div><button class="btn" onClick=${() => refresh(true)}>Try again</button></div>`} /></div>`

/** Sections remount per cluster, so nothing loaded from one is shown under another. */
const Section = ({ name }) => html`<${SECTION[name]} key=${`${name} ${state.on}`} />`
const Sections = () => html`<${Tabs} label="Sections" value=${state.tab} onInput=${(tab) => patch({ tab, view: { name: 'home' } })} tabs=${SECTIONS} />`

const App = () => {
  const [, tick] = useState(0)
  useEffect(() => {
    onChange(() => tick((value) => value + 1))
    const room = matchMedia('(min-width: 820px)')
    const fit = () => patch({ wide: room.matches })
    room.addEventListener('change', fit)
    fit()
    request('surface.get').then(({ surface, view }) => patch({ surface, view: view ?? state.view }), () => {})
    const shown = orca.plugin.on('window.show', ({ view }) => state.surface === 'editor' && patch({ view, tab: 'indexes' }))
    // The other surface may have changed the list; each keeps its own chosen cluster.
    const changed = orca.plugin.on('connections.changed', (connections) => {
      patch({ connections })
      if (!connections.list.some((item) => item.id === state.on)) use(connections.active)
    })
    request('connections.get').then(
      (connections) => {
        patch({ connections, on: connections.active })
        void refresh()
      },
      (error) => {
        patch({ connections: { active: null, list: [] } })
        toast(messageOf(error), 'bad')
      }
    )
    const timer = window.setInterval(() => document.visibilityState === 'visible' && refresh(), REFRESH_MS)
    return () => {
      clearInterval(timer)
      room.removeEventListener('change', fit)
      shown.dispose()
      changed.dispose()
    }
  }, [])
  return html`${screen()}
    <div aria-live="polite">${state.toast && html`<div class="toast"><i class="dot ${state.toast.tone}"></i><p>${state.toast.text}</p>
      <${IconButton} icon="close" label="Dismiss" onPress=${() => patch({ toast: null })} /></div>`}</div>`
}

function screen() {
  const { view, connections, indexes, wide, tab } = state
  if (!connections) return html`<div class="pad"><${Bones} /></div>`
  if (!connection()) return html`<main class="shell"><${ConnectionForm} key="new" id=${null} /></main>`
  if (view.name === 'connection') return html`<main class="shell"><${ConnectionForm} key=${view.id ?? 'new'} id=${view.id} /></main>`
  const item = view.name === 'index' ? indexes?.find((one) => one.index === view.index) : null
  const detail = item && html`<${IndexView} key=${`${state.on} ${item.index}`} item=${item} />`
  if (wide && tab === 'indexes') {
    return html`<div class="shell"><${Top} /><${Sections} /><div class="split">
      <nav class="body" aria-label="Indexes"><${Problem} /><${Section} name="indexes" /></nav>
      <main class="shell">${detail || html`<${Empty} icon="database" title="No index selected" text="Choose one from the list." />`}</main></div></div>`
  }
  if (detail) return html`<main class="shell">${detail}</main>`
  return html`<main class="shell"><${Top} /><${Sections} /><div class="body" role="tabpanel"><${Problem} /><${Section} name=${tab} /></div></main>`
}

render(html`<${App} />`, /** @type {Element} */ (document.getElementById('app')))
