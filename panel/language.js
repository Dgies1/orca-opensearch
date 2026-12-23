// The search line's language: words, `field: value`, comparisons, and, or, not and brackets.
import { kindOf, problemOf, rank, typed, wildcard, within } from './query.js'

/** @typedef {import('./query.js').Item} Item */
/** @typedef {{ from: number, to: number, text: string, quoted: boolean }} Value */
/** @typedef {{ type: 'words', from: number, to: number, text: string, quoted: boolean }} Words */
/** @typedef {{ type: 'clause', from: number, to: number, nameTo: number, opTo: number, op: string, item: Item | null, values: Value[] }} Clause */
/** @typedef {Words | Clause | { type: 'not', item: Tree } | { type: 'and' | 'or', items: Tree[] }} Tree */
/** @typedef {{ from: number, to: number, message: string }} Problem */
/** @typedef {{ tree: Tree, problems: Problem[], clauses: Clause[], words: Words[], keywords: { from: number, to: number }[] }} Parsed */

const OPERATOR = /\s*(!=|>=|<=|[:=<>])(?:\s*(>=|<=|>|<))?/y
const LABEL = { ':': 'is', '>': 'is more than', '>=': 'is at least', '<': 'is less than', '<=': 'is at most', '!=': 'is not' }
const DATE_LABEL = { ':': 'is on', '>': 'is after', '>=': 'is on or after', '<': 'is before', '<=': 'is on or before', '!=': 'is not on' }
/** Comparisons to offer after a field. @returns {[string, string][]} */
export const operatorsFor = (/** @type {Item} */ item) => {
  const kind = kindOf(item.type)
  return Object.entries(kind === 'date' ? DATE_LABEL : LABEL).filter(([op]) => /^(number|date)$/.test(kind) || op === ':' || op === '!=')
}

const unquote = (/** @type {string} */ text) => text.replace(/\\(["\\])/g, '$1')
/** Writes a value so that it reads back as itself. */
export const quote = (/** @type {string} */ value) =>
  /^[^\s()"*\\:=<>!-][^\s()"*\\]*$/.test(value) && !value.includes('..') && !/^(and|or|not)$/i.test(value)
    ? value
    : /^-\d[\d.]*$/.test(value) ? value : `"${value.replace(/["\\]/g, '\\$&')}"`
const name = (/** @type {string} */ path) => (/^[^\s()":=<>!-][^\s()":=<>!]*$/.test(path) && !/^(and|or|not)$/i.test(path) ? path : `"${path.replace(/["\\]/g, '\\$&')}"`)
export const clauseText = (/** @type {string} */ path, /** @type {string} */ value, op = ':') => `${name(path)}${op === ':' ? '' : ' '}${op} ${quote(value)}`
/** What choosing a field writes; numbers and dates go on to a comparison. */
export const fieldText = (/** @type {Item} */ item) => name(item.path) + (/^(number|date)$/.test(kindOf(item.type)) ? ' ' : ': ')

/** Reads a search. Anything half-written is left out, not refused, so it can run while being typed. @returns {Parsed} */
export function parse(/** @type {string} */ text, /** @type {Item[]} */ fields) {
  let at = 0
  /** @type {Parsed} */
  const out = { tree: { type: 'and', items: [] }, problems: [], clauses: [], words: [], keywords: [] }
  const match = (/** @type {RegExp} */ pattern) => {
    pattern.lastIndex = at
    return pattern.exec(text)
  }
  const space = () => (at = (match(/\s*/y)?.[0].length ?? 0) + at)
  const isWord = (/** @type {string} */ word) => match(new RegExp(`${word}(?=[\\s()]|$)`, 'iy'))
  const keyword = (/** @type {string} */ word) => {
    if (!isWord(word)) return false
    out.keywords.push({ from: at, to: (at += word.length) })
    return true
  }
  const known = (/** @type {string} */ path) =>
    fields.find((item) => item.path === path) ?? fields.find((item) => item.path.toLowerCase() === path.toLowerCase()) ?? null
  const holds = (/** @type {Item | null} */ item) => item !== null && !/^(object|nested)$/.test(item.type)

  /** @returns {Value | null} */
  const value = () => {
    const from = at
    const quoted = match(/"((?:[^"\\]|\\.)*)"?/y)
    if (quoted) return { from, to: (at += quoted[0].length), text: unquote(quoted[1]), quoted: true }
    if (isWord('and') || isWord('or') || isWord('not')) return null
    const word = match(/[^\s()"]+/y)
    if (!word) return null
    // `year > tag: x` misses a value; it does not compare with "tag:".
    const next = /^([^\s()":=<>!]+)\s*[:=<>!]/.exec(text.slice(at))
    if (next && holds(known(next[1]))) return null
    return { from, to: (at += word[0].length), text: word[0], quoted: false }
  }

  /** @returns {Tree | null} */
  const primary = () => {
    const from = at
    if (text[at] === '(') {
      at++
      const inner = either(true)
      space()
      if (text[at] === ')') at++
      return inner
    }
    const quoted = match(/"((?:[^"\\]|\\.)*)"?/y)
    const plain = quoted ? null : match(/(?:[^\s()":=<>!]|!(?!=))+/y)
    if (!quoted && !plain) {
      at++
      out.problems.push({ from, to: at, message: `Put a field before ${text[from]}, or quotes around text that holds it.` })
      return null
    }
    const words = quoted ? unquote(quoted[1]) : (plain?.[0] ?? '')
    at += (quoted ?? plain)?.[0].length ?? 0
    const nameTo = at
    const item = known(words)
    const sign = match(OPERATOR)
    // Addresses and times hold a colon too.
    const literal = !item && (/^:\/\//.test(text.slice(at)) || /^\d+$/.test(words))
    if (literal) at += match(/[^\s()"]*/y)?.[0].length ?? 0
    if (!sign || literal || (quoted && !item)) {
      /** @type {Words} */
      const node = { type: 'words', from, to: at, text: literal ? text.slice(from, at) : words, quoted: Boolean(quoted) || literal }
      out.words.push(node)
      return node
    }
    at += sign[0].length
    const opTo = at
    const op = sign[1] === ':' || sign[1] === '=' ? (sign[2] ?? ':') : sign[1]
    space()
    const values = []
    let to = at
    if (text[at] === '(') {
      at++
      for (;;) {
        space()
        if (at >= text.length || text[at] === ')') break
        if (keyword('or')) continue
        const start = at
        const one = value()
        if (one) values.push(one)
        else {
          at = Math.max(at, start + 1)
          while (at < text.length && !/[\s()]/.test(text[at])) at++
          out.problems.push({ from: start, to: at, message: 'List values with or between them, as in (a or b).' })
        }
      }
      if (text[at] === ')') at++
      to = at
    } else {
      const one = value()
      if (one) values.push(one)
      to = at
    }
    /** @type {Clause} */
    const node = { type: 'clause', from, to, nameTo, opTo, op, item: holds(item) ? item : null, values }
    out.clauses.push(node)
    check(node, words, item)
    return node
  }
  const check = (/** @type {Clause} */ node, /** @type {string} */ words, /** @type {Item | null} */ item) => {
    if (!node.item) {
      const inner = fields.find((one) => one.path.startsWith(`${words}.`) && holds(one))
      const near = rank(fields, words).find(holds)
      const message = item && inner ? `${words} holds other fields, such as ${inner.path}.`
        : `There is no field named ${words}.${near ? ` Did you mean ${near.path}?` : ''}`
      out.problems.push({ from: node.from, to: node.nameTo, message })
      return
    }
    const kind = kindOf(node.item.type)
    if (/[<>]/.test(node.op) && !/^(number|date|keyword|ip)$/.test(kind)) {
      out.problems.push({ from: node.nameTo, to: node.opTo, message: `${node.item.path} is ${node.item.type}, so it cannot be compared. Use a colon.` })
    }
    for (const one of node.values) {
      if (one.text === '*' && !one.quoted) continue
      const parts = rangeOf(node.item, one) ?? [one.text]
      const wrong = kind === 'other' ? `For ${node.item.type} fields only * (any value) works here.`
        : kind === 'boolean' && !/^(true|false)$/.test(one.text) ? 'Enter true or false.'
        : parts.map((part) => problemOf(/** @type {Item} */ (node.item), part)).find(Boolean)
      if (wrong) out.problems.push({ from: one.from, to: one.to, message: wrong })
    }
  }
  /** @returns {Tree | null} */
  const negated = () => {
    if (keyword('not')) {
      space()
      if (at >= text.length || text[at] === ')') return null
      const item = negated()
      return item && { type: 'not', item }
    }
    if (match(/-(?=[\p{L}\p{N}_"(])/uy)) {
      out.keywords.push({ from: at, to: ++at })
      const item = primary()
      return item && { type: 'not', item }
    }
    return primary()
  }
  const every = (/** @type {boolean} */ inside) => {
    /** @type {Tree[]} */
    const items = []
    for (;;) {
      space()
      if (at >= text.length || isWord('or')) break
      if (text[at] === ')') {
        if (inside) break
        out.problems.push({ from: at, to: ++at, message: 'This bracket closes nothing.' })
        continue
      }
      if (keyword('and')) continue
      const item = negated()
      if (item) items.push(item)
    }
    return items.length === 1 ? items[0] : /** @type {Tree} */ ({ type: 'and', items })
  }
  const either = (/** @type {boolean} */ inside) => {
    const items = [every(inside)]
    while (keyword('or')) items.push(every(inside))
    return items.length === 1 ? items[0] : /** @type {Tree} */ ({ type: 'or', items })
  }
  out.tree = either(false)
  // A field name with a space after it is waiting for its comparison.
  const last = out.words.at(-1)
  if (last && !last.quoted && last.to < text.length && !text.slice(last.to).trim() && holds(known(last.text))) last.text = ''
  return out
}

/** The two ends of `a..b`, either of which may be empty. */
function rangeOf(/** @type {Item} */ item, /** @type {Value} */ value) {
  if (value.quoted || !/^(number|date|ip)$/.test(kindOf(item.type))) return null
  const parts = value.text.split('..')
  return parts.length === 2 ? parts : null
}

/** @returns {any} */
function oneValue(/** @type {Item} */ item, /** @type {string} */ op, /** @type {Value} */ value) {
  const { path } = item
  const { text, quoted } = value
  if (text === '*' && !quoted) return { exists: { field: path } }
  if (!text.trim()) return null
  const limits = { '>': 'gt', '>=': 'gte', '<': 'lt', '<=': 'lte' }[op]
  if (limits) return { range: { [path]: { [limits]: typed(item, text) } } }
  const range = rangeOf(item, value)
  if (range) {
    const [from, to] = range
    return from || to ? { range: { [path]: { ...(from && { gte: typed(item, from) }), ...(to && { lte: typed(item, to) }) } } } : null
  }
  const kind = kindOf(item.type)
  if (!quoted && text.includes('*') && /^(text|keyword)$/.test(kind)) return wildcard(path, text)
  if (kind === 'text') return quoted ? { match_phrase: { [path]: text } } : { match: { [path]: { query: text, operator: 'and' } } }
  if (kind === 'alias') return { match: { [path]: text } }
  if (kind === 'keyword') return { term: { [path]: { value: text, case_insensitive: true } } }
  return { term: { [path]: kind === 'boolean' ? text === 'true' : typed(item, text) } }
}

const some = (/** @type {any[]} */ list) => (list.length === 1 ? list[0] : { bool: { should: list, minimum_should_match: 1 } })
const both = (/** @type {any[]} */ list) => (list.length === 1 ? list[0] : { bool: { must: list } })
const settle = ({ query, not, nested }) => (not ? { bool: { must_not: [within(nested, query)] } } : within(nested, query))

/** @returns {{ query: any, not: boolean, nested: string } | null} null when nothing in it is finished */
function compile(/** @type {Tree} */ tree) {
  if (tree.type === 'words') {
    const { text, quoted } = tree
    if (!text.trim()) return null
    const query = !quoted && text.includes('*')
      ? { query_string: { query: text.replace(/[+\-=&|><!(){}[\]^"~?:\\/]/g, '\\$&'), lenient: true } }
      : { multi_match: { query: text, lenient: true, ...(quoted && { type: 'phrase' }) } }
    return { query, not: false, nested: '' }
  }
  if (tree.type === 'clause') {
    const { item, op, values } = tree
    if (!item) return null
    const found = values.flatMap((value) => oneValue(item, op === '!=' ? ':' : op, value) ?? [])
    return found.length ? { query: some(found), not: op === '!=', nested: item.nested } : null
  }
  if (tree.type === 'not') {
    const inner = compile(tree.item)
    return inner && { ...inner, not: !inner.not }
  }
  const parts = tree.items.flatMap((item) => compile(item) ?? [])
  if (parts.length < 2) return parts[0] ?? null
  if (tree.type === 'or') return { query: some(parts.map(settle)), not: false, nested: '' }
  const must = []
  for (const nested of new Set(parts.filter((one) => !one.not).map((one) => one.nested))) {
    const queries = parts.filter((one) => !one.not && one.nested === nested).map((one) => one.query)
    // Conditions on one nested list are about the same item in it.
    must.push(...(nested ? [within(nested, both(queries))] : queries))
  }
  const not = parts.filter((one) => one.not).map((one) => within(one.nested, one.query))
  return { query: not.length ? { bool: { ...(must.length && { must }), must_not: not } } : both(must), not: false, nested: '' }
}
/** The OpenSearch query for a search. */
export function toQuery(/** @type {Tree} */ tree) {
  const made = compile(tree)
  return made ? settle(made) : { match_all: {} }
}

const covers = (/** @type {Tree} */ tree, /** @type {number} */ at) =>
  'items' in tree ? tree.items.some((one) => covers(one, at)) : tree.type === 'not' ? covers(tree.item, at) : tree.from <= at && at <= tree.to
/** What else must match, apart from the part at the cursor; its alternatives do not count. @returns {Tree} */
export function around(/** @type {Tree} */ tree, /** @type {number} */ at) {
  if (!covers(tree, at)) return tree
  if (tree.type !== 'and') return { type: 'and', items: [] }
  return { type: 'and', items: tree.items.map((one) => (covers(one, at) ? around(one, at) : one)) }
}

/**
 * What the cursor is in: the start of a condition, a comparison, or a value. `from` and `to` are what a choice replaces.
 * @returns {{ kind: 'start' | 'operator' | 'value', from: number, to: number, typed: string, item: Item | null }}
 */
export function placeIn(/** @type {Parsed} */ parsed, /** @type {string} */ text, /** @type {number} */ at, /** @type {Item[]} */ fields) {
  for (const clause of parsed.clauses) {
    if (!clause.item || at < clause.opTo || at > clause.to) continue
    // Past the closing bracket of a list, the condition is done.
    if (at === clause.to && text[at - 1] === ')') continue
    const value = clause.values.find((one) => one.from <= at && at <= one.to)
    if (!value) return { kind: 'value', from: at, to: at, typed: '', item: clause.item }
    const split = rangeOf(clause.item, value) ? value.text.lastIndexOf('..', at - value.from - 2) : -1
    const from = split < 0 ? value.from : value.from + split + 2
    return { kind: 'value', from, to: value.to, typed: unquote(text.slice(value.quoted ? from + 1 : from, at).replace(/"$/, '')), item: clause.item }
  }
  const word = parsed.words.find((one) => one.from < at && at <= one.to)
  if (word) return { kind: 'start', from: word.from, to: word.to, typed: text.slice(word.from, at).replace(/^"/, ''), item: null }
  const before = parsed.words.find((one) => one.to < at && !text.slice(one.to, at).trim())
  const item = before && fields.find((one) => one.path === unquote(text.slice(before.from, before.to).replace(/^"|"$/g, '')))
  if (item && !/^(object|nested)$/.test(item.type)) return { kind: 'operator', from: at, to: at, typed: '', item }
  return { kind: 'start', from: at, to: at, typed: '', item: null }
}

/** Adds a condition that must also match. */
export function add(/** @type {string} */ text, /** @type {string} */ condition, /** @type {Item[]} */ fields) {
  const old = text.trim()
  if (!old) return `${condition} `
  if (` ${old} `.includes(` ${condition} `)) return text
  return `${parse(old, fields).tree.type === 'or' ? `(${old})` : old} ${condition} `
}
