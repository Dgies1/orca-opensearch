// Kinds of field, what values they take, and searches that find values to suggest.

/** @typedef {{ path: string, type: string, sortable: boolean, values: boolean, nested: string, format: string }} Item a field, as `fieldsOf` lists it */

const NUMBER = /^(long|integer|short|byte|double|float|half_float|scaled_float|unsigned_long)$/

/** @param {string} type */
export function kindOf(type) {
  if (/^(text|match_only_text|search_as_you_type)$/.test(type)) return 'text'
  if (/^(keyword|constant_keyword|wildcard)$/.test(type)) return 'keyword'
  if (NUMBER.test(type)) return 'number'
  if (/^date(_nanos)?$/.test(type)) return 'date'
  if (type === 'boolean' || type === 'ip') return type
  // An alias has no type of its own here, and still takes a plain match.
  return type === 'alias' ? 'alias' : 'other'
}

const DATE = /^(\d{4}(-\d\d(-\d\d([T ]\d\d(:\d\d(:\d\d(\.\d+)?)?)?(Z|[+-]\d\d:?\d\d)?)?)?)?|\d{10,}|now([+-]\d+[yMwdhHms])*(\/[yMwdhHms])?|.+\|\|.*)$/

/** What is wrong with a value, or nothing. An empty value is unfinished, not wrong. */
export function problemOf(/** @type {Item} */ item, /** @type {string} */ value) {
  const text = value.trim()
  if (!text) return ''
  const kind = kindOf(item.type)
  if (kind === 'number' && !/^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text)) return 'Enter a number.'
  // A field with its own format takes values only OpenSearch can judge.
  if (kind === 'date' && !item.format && !DATE.test(text)) return 'Enter a date such as 2024-01-31, or now-7d.'
  if (kind === 'ip' && !/^(\d{1,3}(\.\d{1,3}){3}|[\da-f]*:[\da-f:.]+)(\/\d{1,3})?$/i.test(text)) return 'Enter a whole address, or a range such as 10.0.0.0/8.'
  return ''
}

/** Only numbers JavaScript keeps exactly; others go as text, which OpenSearch reads just as well. */
export const typed = (/** @type {Item} */ item, /** @type {string} */ value) =>
  NUMBER.test(item.type) && String(Number(value)) === value ? Number(value) : value
const literal = (/** @type {string} */ text) => text.replace(/[*?\\]/g, '\\$&')
/** `pattern` may hold * for any text. */
export const wildcard = (/** @type {string} */ path, /** @type {string} */ pattern) =>
  ({ wildcard: { [path]: { value: pattern.split('*').map(literal).join('*'), case_insensitive: true } } })
export const within = (/** @type {string} */ nested, query) => (nested ? { nested: { path: nested, query } } : query)

/** Fields for what was typed, best first: whole path, then a name within it, then anywhere. */
export function rank(/** @type {Item[]} */ fields, /** @type {string} */ typedText) {
  const text = typedText.trim().toLowerCase()
  const score = (/** @type {string} */ path) =>
    path === text ? 0 : path.startsWith(text) ? 1 : path.includes(`.${text}`) ? 2 : path.includes(text) ? 3 : 4
  return fields
    .map((item) => ({ item, at: score(item.path.toLowerCase()) }))
    .filter((one) => one.at < 4)
    .sort((a, b) => a.at - b.at)
    .map((one) => one.item)
}

/** The field to read suggestions from: itself, or for text its keyword sub-field. */
export function sourceOf(/** @type {Item} */ item, /** @type {Item[]} */ fields) {
  if (item.values) return item
  if (kindOf(item.type) !== 'text') return null
  return fields.find((one) => one.values && one.type === 'keyword' && one.path.startsWith(`${item.path}.`)) ?? null
}

/** A Lucene pattern for `text` in any case. */
const pattern = (/** @type {string} */ text) =>
  [...text].map((char) => {
    const low = char.toLowerCase()
    const high = char.toUpperCase()
    if (low !== high && low.length === char.length && high.length === char.length) return `[${low}${high}]`
    return /[.?+*|{}[\]()"\\#@&<>~^$-]/.test(char) ? `\\${char}` : char
  }).join('')

const SHOWN = 12
/**
 * A search for the commonest values, limited as Dashboards limits its own so a big index is not strained.
 * `inside` also finds values that hold the text further on, which costs more.
 */
export function valuesQuery(/** @type {Item} */ item, /** @type {string} */ text, inside = false, /** @type {any} */ filter = null) {
  const words = kindOf(item.type) === 'keyword'
  const start = words ? text.trim().slice(0, 100) : ''
  const values = { terms: { field: item.path, size: words ? SHOWN : 100, ...(start && { include: `${inside ? '.*' : ''}${pattern(start)}.*` }) } }
  const must = [
    ...(filter && !filter.match_all ? [filter] : []),
    ...(start ? [within(item.nested, inside ? { wildcard: { [item.path]: { value: `*${literal(start)}*`, case_insensitive: true } } } : { prefix: { [item.path]: { value: start, case_insensitive: true } } })] : [])
  ]
  return {
    size: 0,
    track_total_hits: false,
    timeout: '1s',
    terminate_after: 100_000,
    ...(must.length && { query: { bool: { filter: must } } }),
    aggs: item.nested ? { in: { nested: { path: item.nested }, aggs: { values } } } : { values }
  }
}

/** @returns {{ value: string, note: string, count: number }[]} */
export function valuesIn(answer, /** @type {string} */ text) {
  const buckets = (answer?.aggregations?.in ?? answer?.aggregations)?.values?.buckets ?? []
  const start = text.trim().toLowerCase()
  return buckets
    // Longer whole numbers arrive rounded, so they would not match.
    .filter(({ key }) => key !== '' && !(Number.isInteger(key) && !Number.isSafeInteger(key)))
    .map(({ key, key_as_string: text, doc_count: count }) => ({ value: text ?? String(key), note: count.toLocaleString(), count }))
    .filter(({ value }) => value.toLowerCase().includes(start))
    .slice(0, SHOWN)
}

/** One search for values starting with `text` in several fields at once, for when the field is not known. */
export function anywhereQuery(/** @type {Item[]} */ fields, /** @type {string} */ text, /** @type {any} */ filter = null) {
  const start = text.trim().slice(0, 100)
  return {
    size: 0,
    track_total_hits: false,
    timeout: '1s',
    terminate_after: 100_000,
    query: {
      bool: {
        ...(filter && !filter.match_all && { filter: [filter] }),
        should: fields.map(({ path }) => ({ prefix: { [path]: { value: start, case_insensitive: true } } })),
        minimum_should_match: 1
      }
    },
    aggs: Object.fromEntries(fields.map(({ path }, index) => [`f${index}`, { terms: { field: path, size: 3, include: `${pattern(start)}.*` } }]))
  }
}
/** The fields worth looking through for a bare word. */
export const searchable = (/** @type {Item[]} */ fields) => fields.filter((item) => item.values && !item.nested && item.type === 'keyword').slice(0, 12)

const DATES = [['now/d', 'today'], ['now-1d/d', 'yesterday'], ['now-7d/d', '7 days ago'], ['now-30d/d', '30 days ago'], ['now-1y/d', 'a year ago']]
export const datesFor = (/** @type {string} */ text) =>
  DATES.filter(([value, note]) => `${value} ${note}`.includes(text.trim().toLowerCase())).map(([value, note]) => ({ value, note, count: 0 }))
