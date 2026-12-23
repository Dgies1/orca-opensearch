// Holds the clusters' passwords and makes every request; the panel only sees the answers.
import type { OrcaWorkerApi } from 'orca/worker'
import * as opensearch from './opensearch'
import { registerWindow } from './window'
import type { Connections } from './protocol'

/** One secret for everything, so a password is never separated from its address. */
const KEY = 'connections'
type Store = { active: string | null; list: opensearch.Saved[] }

export default function activate(orca: OrcaWorkerApi): void {
  registerWindow(orca)

  async function load(): Promise<Store> {
    const value = await orca.secrets.get(KEY)
    return value === null ? { active: null, list: [] } : (JSON.parse(value) as Store)
  }

  const shown = ({ active, list }: Store): Connections => ({
    active,
    list: list.map(({ password: _, ...rest }) => rest)
  })

  // One change at a time: each rewrites the whole secret.
  let queue: Promise<unknown> = Promise.resolve()
  function change(edit: (store: Store) => Store): Promise<Connections> {
    const next = queue.then(async () => {
      const store = edit(await load())
      try {
        await orca.secrets.set(KEY, JSON.stringify(store))
      } catch (error) {
        throw new Error(
          `Orca could not store the connection. Is a system keyring available? ${(error as Error).message}`
        )
      }
      const connections = shown(store)
      orca.panels.post('connections.changed', connections)
      return connections
    })
    queue = next.catch(() => {})
    return next
  }

  orca.panels.handle('connections.get', async () => shown(await load()))

  orca.panels.handle('connection.save', async (input, { signal }) => {
    const url = opensearch.normalizeUrl(input.url)
    const old = (await load()).list.find((item) => item.id === input.id)
    if (input.password === null && old?.password && old.url !== url) {
      throw new Error('Enter the password again to use it with a different address.')
    }
    const username = input.username.trim()
    const saved: opensearch.Saved = {
      id: old?.id ?? crypto.randomUUID(),
      name: input.name.trim() || new URL(url).host,
      url,
      username,
      password: username ? (input.password ?? old?.password ?? '') : '',
      readOnly: input.readOnly,
      insecure: input.insecure
    }
    await opensearch.verify(saved, signal)
    return change(({ list }) => ({
      active: saved.id,
      list: list.some((item) => item.id === saved.id)
        ? list.map((item) => (item.id === saved.id ? saved : item))
        : [...list, saved]
    }))
  })

  orca.panels.handle('connection.select', ({ id }) => change(({ list }) => ({ active: id, list })))

  orca.panels.handle('connection.delete', ({ id }) =>
    change(({ active, list }) => {
      const rest = list.filter((item) => item.id !== id)
      return { active: active === id ? (rest[0]?.id ?? null) : active, list: rest }
    })
  )

  orca.panels.handle('call', async ({ on, method, path, body, brief }, { signal }) => {
    const saved = (await load()).list.find((item) => item.id === on)
    if (!saved) throw new Error('This connection was removed. Choose another one.')
    return opensearch.call(saved, { method, path, body: body?.join(''), brief }, signal)
  })
}
