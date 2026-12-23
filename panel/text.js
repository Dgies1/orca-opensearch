// Works on JSON and console input as text, so long numbers and formatting survive an edit.

const TOKEN = /"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g

/** Indents JSON without parsing it; lists of plain values stay on one line. */
export function pretty(/** @type {string} */ text) {
  const tokens = text.match(TOKEN) ?? []
  let out = ''
  let depth = 0
  const line = () => '\n' + '  '.repeat(depth)
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token === '{' || token === '[') {
      let end = i + 1
      while (end < tokens.length && !/^[{}[\]]$/.test(tokens[end])) end++
      const flat = end === i + 1 || (token === '[' && tokens[end] === ']')
      if (flat && /^[}\]]$/.test(tokens[end] ?? '')) {
        out += token + tokens.slice(i + 1, end).map((part) => (part === ',' ? ', ' : part)).join('') + tokens[end]
        i = end
        continue
      }
      depth++
      out += token + line()
    } else if (token === '}' || token === ']') {
      depth = Math.max(0, depth - 1)
      out += line() + token
    } else if (token === ',') out += token + line()
    else if (token === ':') out += ': '
    else out += token
  }
  return out
}

/** Splits JSON into `[kind, text]` runs for colouring. */
export function colours(/** @type {string} */ text) {
  /** @type {[string, string][]} */
  const runs = []
  const find = /("(?:[^"\\]|\\.)*")(\s*:)?|\b(?:true|false|null)\b|-?\b\d[\d.eE+-]*/g
  let at = 0
  for (const match of text.matchAll(find)) {
    if (match.index > at) runs.push(['', text.slice(at, match.index)])
    if (match[1]) {
      runs.push([match[2] ? 'k' : 's', match[1]])
      if (match[2]) runs.push(['', match[2]])
    } else runs.push(['n', match[0]])
    at = match.index + match[0].length
  }
  if (at < text.length) runs.push(['', text.slice(at)])
  return runs
}

/** OpenSearch's reason for a failure, in a sentence. */
export function reasonOf(/** @type {number} */ status, /** @type {string} */ text) {
  let reason = ''
  try {
    const { error, message } = JSON.parse(text)
    const cause = error?.root_cause?.[0] ?? error
    const deeper = error?.caused_by?.reason
    reason = typeof error === 'string' ? error : (cause?.reason ?? cause?.details ?? message ?? '')
    if (deeper && !reason.includes(deeper)) reason += `: ${deeper}`
  } catch {
    // An HTML error page says nothing useful.
  }
  const start =
    status === 401 ? 'The cluster rejected the username or password.'
    : status === 403 ? 'This user is not allowed to do this.'
    : status === 409 ? 'Something else changed this first.'
    : reason ? '' : `The cluster answered with HTTP ${status}.`
  return [start, reason.slice(0, 600)].filter(Boolean).join(' ')
}

const REQUEST = /^\s*(GET|HEAD|POST|PUT|PATCH|DELETE)\s+(\S.*?)\s*$/i

/**
 * Reads console text as Dashboards' Dev Tools does: a method and path, then an optional body.
 * @returns {{ method: string, path: string, body: string, from: number, to: number }[]} lines from and to, inclusive
 */
export function requestsIn(/** @type {string} */ text) {
  /** @type {{ method: string, path: string, lines: string[], from: number, to: number }[]} */
  const found = []
  let quoted = false
  text.split('\n').forEach((line, index) => {
    const match = quoted ? null : REQUEST.exec(line)
    const current = found.at(-1)
    if (match) {
      found.push({ method: match[1].toUpperCase(), path: match[2], lines: [], from: index, to: index })
      return
    }
    if (!current || (!quoted && /^\s*(#|\/\/|$)/.test(line))) return
    current.lines.push(line)
    current.to = index
    if ((line.split('"""').length - 1) % 2) quoted = !quoted
  })
  return found.map(({ lines, ...rest }) => {
    // """…""" holds raw text, for scripts.
    const body = lines.join('\n').replace(/"""([\s\S]*?)"""/g, (_, raw) => JSON.stringify(raw.replace(/^\n|\n\s*$/g, '')))
    const many = /(^|\/)(_bulk|_msearch|_msearch\/template)(\?|$)/.test(rest.path)
    return { ...rest, body: body && many ? `${body}\n` : body }
  })
}

/** The request the cursor is in, or the last one above it. */
export function requestAt(/** @type {string} */ text, /** @type {number} */ offset) {
  const line = text.slice(0, offset).split('\n').length - 1
  const all = requestsIn(text)
  return all.filter((item) => item.from <= line).at(-1) ?? all[0] ?? null
}

/** What a console request would destroy, or null when it needs no question. */
export function dangerOf(/** @type {string} */ method, /** @type {string} */ path) {
  const place = path.split('?')[0].replace(/^\/+|\/+$/g, '')
  if (/^_search\/(scroll|point_in_time)/.test(place)) return null
  if (method === 'DELETE') return `This deletes ${place || 'everything'}.`
  if (method !== 'POST') return null
  if (/_delete_by_query$/.test(place)) return `This deletes every matching document in ${place.split('/')[0]}.`
  if (/_update_by_query$/.test(place)) return `This changes every matching document in ${place.split('/')[0]}.`
  if (/_close$/.test(place)) return `This takes ${place.split('/')[0]} offline.`
  return null
}

/**
 * Every field of a mapping with its type, sub-fields included.
 * `values` marks fields whose values can be listed; `nested` is the path of the nested object around it, or empty.
 * @returns {{ path: string, type: string, sortable: boolean, values: boolean, nested: string, format: string }[]}
 */
export function fieldsOf(/** @type {any} */ mapping, prefix = '', nested = '') {
  return Object.entries(mapping?.properties ?? {}).flatMap(([name, field]) => {
    const path = prefix + name
    const type = field.type ?? 'object'
    const within = type === 'nested' ? path : nested
    return [
      { path, type, sortable: !within && sortable(field), values: sortable(field), nested, format: field.format ?? '' },
      ...Object.entries(field.fields ?? {}).map(([sub, value]) => ({
        path: `${path}.${sub}`, type: value.type, sortable: !within && sortable(value), values: sortable(value), nested, format: value.format ?? ''
      })),
      ...fieldsOf(field, `${path}.`, within)
    ]
  })
}
const sortable = (field) =>
  field.doc_values !== false &&
  /^(keyword|date|date_nanos|boolean|ip|long|integer|short|byte|double|float|half_float|scaled_float|unsigned_long)$/.test(field.type ?? '')

export const sizeOf = (/** @type {number} */ bytes) => {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let step = 0
  while (bytes >= 1024 && step < 4) {
    bytes /= 1024
    step++
  }
  return `${bytes < 10 && step ? bytes.toFixed(1) : Math.round(bytes)} ${units[step]}`
}
