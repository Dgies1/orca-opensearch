import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import { access, rm } from 'node:fs/promises'
import type { OrcaWorkerApi } from 'orca/worker'
import { registerWindow } from './window'

const root = `/tmp/opensearch-window-test-${Date.now()}`
const folder = `${root}/OpenSearch`
afterEach(() => rm(root, { recursive: true }))

const mounted = (known: boolean, run: (args: string[]) => Promise<void>) => {
  const row = { id: 'w', kind: 'folder', name: 'x', path: folder, branch: null, hostId: 'local' }
  const results = { 'workspace.list': { workspaces: known ? [row] : [], truncated: false } }
  const activate = (orca: OrcaWorkerApi) => registerWindow(orca, run, folder)
  return mountWorker({ default: activate }, { host: mockHost({ results }) })
}
const view = { name: 'index', index: 'books' } as const
const target = ['--worktree', `path:${folder}`]

test('adds its workspace once, then opens the file and the window', async () => {
  const calls: string[][] = []
  const run = async (args: string[]) => void calls.push(args)
  const first = await mounted(false, run)
  await Promise.all([
    first.request('window.open', { view }),
    first.request('window.open', { view })
  ])
  await access(`${folder}/OpenSearch`)
  const open = [['file', 'open', 'OpenSearch', ...target], ['open', '--new-window', ...target]]
  assert.deepEqual(calls, [['repo', 'add', '--path', folder, '--kind', 'folder'], ...open])
  assert.deepEqual(first.posts[0], { event: 'window.show', payload: { view } })
  assert.deepEqual(first.refusals, [])

  calls.length = 0
  await (await mounted(true, run)).request('window.open', { view })
  assert.deepEqual(calls, open)
})

test('reports why a window did not open, and can try again', async () => {
  let fails = true
  const worker = await mounted(true, async () => {
    if (fails) throw new Error('Orca could not open the window.')
  })
  await assert.rejects(worker.request('window.open', { view }), /could not open the window/)
  assert.equal(worker.posts.length, 0)
  fails = false
  await worker.request('window.open', { view })
})
