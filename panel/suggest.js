// Fields and values of the chosen cluster, for suggestions. A failure here only means no suggestions.
import { at, es, state } from './lib.js'
import { anywhereQuery, datesFor, kindOf, searchable, sourceOf, valuesIn, valuesQuery } from './query.js'
import { fieldsOf } from './text.js'

/** @typedef {import('./query.js').Item} Item */

/** @type {Map<string, { at: number, fields: Promise<Item[]> }>} */
const known = new Map()
/** The fields of an index, alias or pattern; kept for a minute. */
export function fieldsFor(/** @type {string} */ index) {
  const key = `${state.on} ${index}`
  const old = known.get(key)
  if (old && Date.now() - old.at < 60_000) return old.fields
  const fields = es('GET', `/${index.split(',').map(at).join(',')}/_mapping`).then(
    (answer) => {
      /** @type {Map<string, Item>} */
      const all = new Map()
      for (const { mappings } of Object.values(answer)) for (const field of fieldsOf(mappings)) if (!all.has(field.path)) all.set(field.path, field)
      return [...all.values()]
    },
    () => {
      known.delete(key)
      return []
    }
  )
  known.set(key, { at: Date.now(), fields })
  return fields
}

/** @returns {Promise<{ value: string, note: string, count: number }[]>} */
export async function valuesFor(/** @type {string} */ index, /** @type {Item} */ item, /** @type {Item[]} */ fields, /** @type {string} */ text, /** @type {any} */ filter = null) {
  if (kindOf(item.type) === 'date') return datesFor(text)
  // Counts need a search, which only an empty text asks for.
  if (item.type === 'boolean' && text) return ['true', 'false'].map((value) => ({ value, note: '', count: 0 }))
  const source = sourceOf(item, fields)
  if (!source) return []
  const ask = async (/** @type {boolean} */ inside) =>
    valuesIn(await es('POST', `/${index.split(',').map(at).join(',')}/_search`, valuesQuery(source, text, inside, filter)), text)
  try {
    const first = await ask(false)
    if (first.length > 4 || text.trim().length < 3 || kindOf(source.type) !== 'keyword') return first
    // Few values start with the text, so look for it further on in them too.
    const more = await ask(true)
    return [...first, ...more.filter((one) => !first.some((other) => other.value === one.value))].slice(0, 12)
  } catch {
    return []
  }
}

/** Values starting with `text` in whichever fields hold them. @returns {Promise<{ path: string, value: string, note: string }[]>} */
export async function valuesAnywhere(/** @type {string} */ index, /** @type {Item[]} */ fields, /** @type {string} */ text, /** @type {any} */ filter = null) {
  const list = searchable(fields)
  if (!list.length || text.trim().length < 2) return []
  try {
    const answer = await es('POST', `/${at(index)}/_search`, anywhereQuery(list, text, filter))
    return list
      .flatMap(({ path }, number) => valuesIn({ aggregations: { values: answer.aggregations?.[`f${number}`] } }, text).map((one) => ({ path, ...one })))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8)
  } catch {
    return []
  }
}
