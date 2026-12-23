// Opens the panel in its own Orca window. Orca gives a window to a workspace, and draws a plugin
// there only as the editor of a file, so this keeps a folder workspace with one empty file in it.
import { execFile } from 'node:child_process'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { WindowView } from './protocol'

const FILE = 'OpenSearch'
/** How long a new window has to load and ask what to show. */
const PENDING_MS = 30_000

/** The `orca` command of the Orca this plugin runs in; plugins have no other way to open windows. */
async function findCli(): Promise<string> {
  const name = { win32: 'orca.exe', darwin: 'orca' }[process.platform] ?? 'orca-ide'
  const app = dirname(process.execPath)
  const { ORCA_USER_DATA_PATH: data } = process.env
  const places = [
    data && join(data, 'linux-orca-cli-shim', 'orca'),
    process.resourcesPath && join(process.resourcesPath, 'bin', name),
    join(app, 'resources', 'bin', name),
    join(app, '..', 'Resources', 'bin', name)
  ]
  for (const place of places) {
    if (!place) continue
    try {
      await access(place)
      return place
    } catch {
      // Try the next place.
    }
  }
  throw new Error("Could not find Orca's command line tool, which opens the window.")
}

async function runCli(args: string[]): Promise<void> {
  const cli = await findCli()
  await new Promise<void>((resolve, reject) => {
    execFile(cli, [...args, '--json'], { timeout: 25_000 }, (error, stdout, stderr) => {
      if (!error) return resolve()
      let reason = stderr.trim() || error.message
      try {
        reason = JSON.parse(stdout).error.message
      } catch {
        // Not JSON: keep what it printed.
      }
      reject(new Error(`Orca could not open the window. ${reason.slice(0, 300)}`))
    })
  })
}

export function registerWindow(
  orca: OrcaWorkerApi,
  run = runCli,
  folder = join(homedir(), '.local', 'share', 'orca-opensearch', 'OpenSearch')
): void {
  let pending: { view: WindowView; at: number } | null = null
  let opening: Promise<void> | null = null

  // Only the host knows for sure which surface asks.
  orca.panels.handle('surface.get', async (_input, { panel }) => {
    const inWindow = panel.surface === 'editor'
    const view = inWindow && pending && Date.now() - pending.at < PENDING_MS ? pending.view : null
    if (inWindow) {
      pending = null
      orca.log('OpenSearch window loaded.')
    }
    return { surface: panel.surface, view }
  })

  async function open(): Promise<void> {
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, FILE), '', { flag: 'a' })
    const { workspaces } = await orca.host.call('workspace.list')
    if (!workspaces.some((item) => item.path === folder)) {
      await run(['repo', 'add', '--path', folder, '--kind', 'folder'])
    }
    const workspace = ['--worktree', `path:${folder}`]
    await run(['file', 'open', FILE, ...workspace])
    await run(['open', '--new-window', ...workspace])
  }

  orca.panels.handle('window.open', async ({ view }) => {
    pending = { view, at: Date.now() }
    opening ??= open().finally(() => (opening = null))
    await opening
    // A window that was already open hears this instead of asking.
    orca.panels.post('window.show', { view })
    return null
  })
}
