// Talks HTTP to a cluster, and decides what a read-only connection may send.
import { request as http } from 'node:http'
import type { Incoming } from 'node:http'
import { request as https } from 'node:https'
import type { Answer, Connection } from './protocol'

export type Saved = Connection & { password: string }

/** Under the time the panel allows, so the panel gets this file's message. */
const TIMEOUT_MS = 55_000
/** Orca takes strings up to 16 KiB; a UTF-16 unit is at most 3 bytes. */
const PIECE = 4_000
/** Orca takes answers up to 1 MiB, with quotes escaped. */
const MAX_ANSWER_BYTES = 900_000
const MAX_READ_BYTES = 64 * 1024 * 1024

export function normalizeUrl(input: string): string {
  const text = input.trim()
  let url: URL
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`)
  } catch {
    throw new Error('Enter the address of your cluster, such as https://search.example.com:9200.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('The address must start with https:// or http://.')
  }
  if (url.username || url.password) {
    throw new Error('Leave the username and password out of the address.')
  }
  // A path stays: some proxies serve the cluster under one.
  return url.origin + url.pathname.replace(/\/+$/, '')
}

/** Resolves a path inside the connection's address, and nowhere else. */
export function target(base: string, path: string): URL {
  const url = new URL(`${base}/${path.replace(/^\/+/, '')}`)
  const root = new URL(base)
  const prefix = root.pathname.replace(/\/$/, '')
  if (url.origin !== root.origin || !url.pathname.startsWith(`${prefix}/`)) {
    throw new Error('That path leaves the cluster address.')
  }
  url.hash = ''
  return url
}

const READ_POSTS =
  /(^|\/)(_search|_msearch|_count|_mget|_analyze|_explain\/[^/]+|_field_caps|_validate\/query|_search\/template|_msearch\/template|_render\/template|_search\/scroll|_rank_eval|_simulate|_mtermvectors|_termvectors\/[^/]+|_cluster\/allocation\/explain|_index_template\/_simulate(_index)?(\/[^/]+)?|_plugins\/_ppl|_plugins\/_(sql|ppl)\/_explain)$/
const DOCUMENT = /(^|\/)(_doc|_create|_update)\/[^/]*$/

/** Whether a request only reads. Anything not known to be a read counts as a change. */
export function onlyReads(method: string, pathname: string, body = ''): boolean {
  // `_refresh` and the like also answer to GET, but change no data or settings.
  if (method === 'GET' || method === 'HEAD') return true
  const path = pathname.replace(/\/+$/, '')
  if (method !== 'POST' || DOCUMENT.test(path)) return false
  if (/(^|\/)_plugins\/_sql$/.test(path)) {
    try {
      return /^\s*(select|show|describe)\b/i.test(JSON.parse(body).query)
    } catch {
      return false
    }
  }
  return READ_POSTS.test(path)
}

export function pieces(text: string): string[] {
  const list: string[] = []
  for (let start = 0; start < text.length; ) {
    let end = Math.min(start + PIECE, text.length)
    // Never split a surrogate pair: half of one does not survive UTF-8.
    const last = text.charCodeAt(end - 1)
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--
    list.push(text.slice(start, end))
    start = end
  }
  return list
}

function fit(text: string): { text: string; cut: boolean } {
  const size = (part: string) => new TextEncoder().encode(JSON.stringify(part)).length
  if (size(text) <= MAX_ANSWER_BYTES) return { text, cut: false }
  let used = 0
  let kept = ''
  for (const piece of pieces(text)) {
    used += size(piece)
    if (used > MAX_ANSWER_BYTES) break
    kept += piece
  }
  return { text: kept, cut: true }
}

/** Quotes whole numbers too long for JavaScript, which would otherwise show them rounded. */
export const quoteLong = (json: string) =>
  json.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, (token) =>
    /^-?\d{16,}$/.test(token) ? `"${token}"` : token
  )

/** Shortens long strings and number lists, such as embeddings, so a page of documents stays small. */
export function brief(value: unknown): unknown {
  if (typeof value === 'string') return value.length > 300 ? `${value.slice(0, 300)}…` : value
  if (Array.isArray(value)) {
    if (value.length > 20 && value.every((item) => typeof item === 'number')) {
      return `[${value.length} numbers]`
    }
    const list = value.slice(0, 20).map(brief)
    return value.length > 20 ? [...list, `… ${value.length - 20} more`] : list
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, brief(item)]))
  }
  return value
}

export async function call(
  saved: Saved,
  input: { method: string; path: string; body?: string; brief?: boolean },
  signal: AbortSignal
): Promise<Answer> {
  const method = input.method.toUpperCase()
  if (!/^(GET|HEAD|POST|PUT|PATCH|DELETE)$/.test(method)) throw new Error(`Unknown method ${method}.`)
  const url = target(saved.url, input.path)
  const body = input.body ?? ''
  const reads = onlyReads(method, url.pathname.slice(new URL(saved.url).pathname.replace(/\/$/, '').length), body)
  if (saved.readOnly && !reads) {
    throw new Error(`${saved.name} is read-only here, so ${method} ${url.pathname} was not sent.`)
  }

  const started = Date.now()
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  // Node's own client, because fetch cannot send a body with GET as OpenSearch's examples do.
  const send = url.protocol === 'https:' ? https : http
  const lines = /(^|\/)(_bulk|_msearch|_msearch\/template)$/.test(url.pathname)
  const headers: Record<string, string | number> = { Accept: 'application/json' }
  if (saved.username) {
    const bytes = new TextEncoder().encode(`${saved.username}:${saved.password}`)
    headers.Authorization = `Basic ${btoa(String.fromCharCode(...bytes))}`
  }
  if (body) {
    headers['Content-Type'] = lines ? 'application/x-ndjson' : 'application/json'
    headers['Content-Length'] = new TextEncoder().encode(body).length
  }
  let status: number
  let text = ''
  let short = false
  try {
    const response = await new Promise<Incoming>((resolve, reject) => {
      const outgoing = send(
        url,
        {
          method,
          headers,
          signal: AbortSignal.any([signal, timeout]),
          ...(saved.insecure && { rejectUnauthorized: false })
        },
        resolve
      )
      outgoing.on('error', reject)
      outgoing.end(body)
    })
    status = response.statusCode ?? 0
    const decoder = new TextDecoder()
    let size = 0
    for await (const chunk of response) {
      size += chunk.length
      if (size > MAX_READ_BYTES) {
        short = true
        break
      }
      text += decoder.decode(chunk, { stream: true })
    }
    text += decoder.decode()
  } catch (error) {
    if (signal.aborted) throw error
    const unsure = reads ? '' : ' The change may still have gone through.'
    if (timeout.aborted) throw new Error(`${saved.name} did not answer in time.${unsure}`)
    const { code, message } = error as Error & { code?: string }
    if (/CERT|SIGNED|SSL|TLS/i.test(code ?? '')) {
      throw new Error(`The certificate of ${saved.url} could not be verified (${code}).`)
    }
    throw new Error(`Could not reach ${saved.url} (${code ?? message}).${unsure}`)
  }
  if (status >= 300 && status < 400) {
    throw new Error(`${saved.url} redirects elsewhere. Use the final address, including https://.`)
  }
  if (input.brief && !short) {
    try {
      text = JSON.stringify(brief(JSON.parse(quoteLong(text))))
    } catch {
      // Not JSON: pass it on as it is.
    }
  }
  const fitted = fit(text)
  return { status, text: pieces(fitted.text), cut: fitted.cut || short, ms: Date.now() - started }
}

export async function verify(saved: Saved, signal: AbortSignal): Promise<void> {
  const answer = await call(saved, { method: 'GET', path: '/' }, signal)
  if (answer.status === 401) throw new Error('The cluster rejected the username or password.')
  if (answer.status === 403) throw new Error('This user may not read the cluster information.')
  let version: unknown
  try {
    version = JSON.parse(answer.text.join('')).version?.number
  } catch {
    // Not a cluster.
  }
  if (typeof version !== 'string') {
    throw new Error(`${saved.url} does not look like an OpenSearch cluster (HTTP ${answer.status}).`)
  }
}
