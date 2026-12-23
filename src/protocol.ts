// The panel <-> worker contract, declared once for both sides.

/** What the panel may know of a saved cluster; the password stays in the worker. */
export type Connection = {
  id: string
  name: string
  url: string
  username: string
  /** The worker refuses every request that could change this cluster. */
  readOnly: boolean
  /** Accept a certificate that cannot be verified. */
  insecure: boolean
}
export type Connections = { active: string | null; list: Connection[] }

export type CallInput = {
  /** A connection id, named on every call so a late click never reaches another cluster. */
  on: string
  method: string
  path: string
  /** Text in pieces, since Orca refuses a string over 16 KiB. */
  body?: string[]
  /** Shorten long values, for lists of documents. */
  brief?: boolean
}
export type Answer = {
  status: number
  text: string[]
  /** The answer was too large and `text` holds only its start. */
  cut: boolean
  ms: number
}
/** What the separate window opens on. */
export type WindowView = { name: 'home' } | { name: 'index'; index: string }

declare module 'orca' {
  interface PluginPanelEvents {
    /** To the window: show this. The sidebar ignores it. */
    'window.show': { view: WindowView }
    'connections.changed': Connections
  }
  interface PluginRequests {
    /** Where the caller is drawn, and for a new window what to show. */
    'surface.get': { output: { surface: 'panel' | 'editor'; view: WindowView | null } }
    'window.open': { input: { view: WindowView }; output: null }
    'connections.get': { output: Connections }
    /** Checks the cluster answers, then saves. A null password keeps the saved one. */
    'connection.save': {
      input: Omit<Connection, 'id'> & { id: string | null; password: string | null }
      output: Connections
    }
    'connection.select': { input: { id: string }; output: Connections }
    'connection.delete': { input: { id: string }; output: Connections }
    'call': { input: CallInput; output: Answer }
  }
}
