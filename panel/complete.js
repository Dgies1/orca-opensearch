// What can be typed at a place in a query or a console request. Works on text, so half-written JSON is fine.

/** @typedef {import('./query.js').Item} Item */
/** @typedef {{ path: string[], role: 'key' | 'value', typed: string, from: number, quoted: boolean }} Place `from` is where the typed text starts */
/** @typedef {{ label: string, detail: string, insert: string }} Option `insert` holds a | where the cursor goes */

/** Reads the JSON before the cursor. Null inside a comment, a """ string, or where nothing fits. @returns {Place | null} */
export function placeAt(/** @type {string} */ text) {
  /** @type {{ list: boolean, key: string, role: 'key' | 'colon' | 'value' | 'comma' }[]} */
  const stack = []
  let role = /** @type {'key' | 'colon' | 'value' | 'comma'} */ ('value')
  const place = (typed, from, quoted) =>
    role === 'key' || role === 'value'
      ? { path: stack.filter((one, index) => !one.list && (role === 'value' || index < stack.length - 1)).map((one) => one.key), role, typed, from, quoted }
      : null
  const find = /"""[\s\S]*?(?:"""|$)|"(?:[^"\\\n]|\\.)*("?)|[{}[\],:]|[^\s{}[\],:"]+/g
  for (const match of text.matchAll(find)) {
    const token = match[0]
    const end = match.index + token.length
    if (token.startsWith('"""')) {
      if (end === text.length) return null
      role = 'comma'
    } else if (token === '{' || token === '[') {
      stack.push({ list: token === '[', key: '', role })
      role = token === '{' ? 'key' : 'value'
    } else if (token === '}' || token === ']') {
      stack.pop()
      role = 'comma'
    } else if (token === ',') role = stack.at(-1)?.list ? 'value' : 'key'
    else if (token === ':') role = 'value'
    else {
      const quoted = token[0] === '"'
      if (end === text.length && !(quoted && match[1])) return place(quoted ? token.slice(1) : token, match.index + (quoted ? 1 : 0), quoted)
      if (role === 'key') {
        const top = stack.at(-1)
        if (top) top.key = quoted ? token.slice(1, -1) : token
        role = 'colon'
      } else role = 'comma'
    }
  }
  return place('', text.length, false)
}

/**
 * A place in a body. `keys` are fixed names; `fields` takes field names and `names` any name, each leading to the
 * node given; `values` are fixed values or a kind of value to look up; `shell` is what a new one starts as.
 * @typedef {{ keys?: Record<string, string>, fields?: string, names?: string, values?: string[] | 'field' | 'value' | 'index', shell?: string }} Node
 */
const OBJECT = '{ "|" }'
const TEXT = '"|"'
const each = (/** @type {string} */ names, /** @type {string} */ node) => Object.fromEntries(names.split(' ').map((name) => [name, node]))
const METRICS = 'avg sum min max stats extended_stats cardinality value_count percentiles missing'
const FIELD_TYPES = 'text keyword long integer short byte double float half_float scaled_float unsigned_long date date_nanos boolean ip object nested geo_point geo_shape knn_vector completion flat_object alias binary search_as_you_type token_count integer_range date_range'

/** @type {Record<string, Node>} */
const NODES = {
  any: { shell: '|' },
  text: { shell: TEXT },
  bool: { values: ['true', 'false'], shell: '|' },
  field: { values: 'field', shell: TEXT },
  fieldList: { values: 'field', shell: '["|"]' },
  value: { values: 'value', shell: TEXT },
  index: { values: 'index', shell: TEXT },
  order: { values: ['asc', 'desc'], shell: TEXT },
  search: {
    keys: {
      query: 'query', aggs: 'aggs', sort: 'sorts', _source: 'source', size: 'any', from: 'any', track_total_hits: 'bool', post_filter: 'query',
      highlight: 'highlight', collapse: 'withField', fields: 'fieldList', docvalue_fields: 'fieldList', search_after: 'list', min_score: 'any',
      terminate_after: 'any', timeout: 'text', explain: 'bool', profile: 'bool', version: 'bool', script: 'script'
    }
  },
  list: { shell: '[|]' },
  source: { keys: each('includes excludes', 'fieldList'), values: 'field', shell: '["|"]' },
  query: {
    keys: {
      match: 'matchFields', term: 'termFields', terms: 'termsFields', range: 'rangeFields', bool: 'boolQuery', exists: 'withField',
      match_all: 'nothing', match_phrase: 'matchFields', match_phrase_prefix: 'matchFields', multi_match: 'multiMatch', prefix: 'termFields',
      wildcard: 'termFields', regexp: 'termFields', fuzzy: 'termFields', ids: 'ids', nested: 'nestedQuery', query_string: 'queryString',
      simple_query_string: 'queryString', constant_score: 'constantScore', function_score: 'functionScore', dis_max: 'disMax', knn: 'knnFields', script: 'script'
    }
  },
  queries: { keys: undefined, shell: '[\n  { "|" }\n]' },
  nothing: { shell: '{}|' },
  matchFields: { fields: 'matchOptions' },
  matchOptions: { keys: { query: 'value', operator: 'operator', fuzziness: 'text', minimum_should_match: 'any', analyzer: 'text', boost: 'any', slop: 'any' }, values: 'value', shell: TEXT },
  operator: { values: ['and', 'or'], shell: TEXT },
  termFields: { fields: 'termOptions' },
  termOptions: { keys: { value: 'value', case_insensitive: 'bool', boost: 'any' }, values: 'value', shell: TEXT },
  termsFields: { fields: 'valueList' },
  valueList: { values: 'value', shell: '["|"]' },
  rangeFields: { fields: 'rangeOptions' },
  rangeOptions: { keys: { ...each('gte lte gt lt', 'value'), format: 'text', time_zone: 'text' } },
  boolQuery: { keys: { ...each('must filter should must_not', 'queries'), minimum_should_match: 'any', boost: 'any' } },
  withField: { keys: { field: 'field' } },
  multiMatch: { keys: { query: 'text', fields: 'fieldList', type: 'matchType', operator: 'operator', fuzziness: 'text' } },
  matchType: { values: ['best_fields', 'most_fields', 'cross_fields', 'phrase', 'phrase_prefix', 'bool_prefix'], shell: TEXT },
  ids: { keys: { values: 'list' } },
  nestedQuery: { keys: { path: 'field', query: 'query', inner_hits: 'nothing', score_mode: 'text' } },
  queryString: { keys: { query: 'text', fields: 'fieldList', default_field: 'field', default_operator: 'operator' } },
  constantScore: { keys: { filter: 'query', boost: 'any' } },
  functionScore: { keys: { query: 'query', functions: 'list', boost_mode: 'text', score_mode: 'text' } },
  disMax: { keys: { queries: 'queries', tie_breaker: 'any' } },
  knnFields: { fields: 'knnOptions' },
  knnOptions: { keys: { vector: 'list', k: 'any', filter: 'query' } },
  script: { keys: { source: 'text', lang: 'text', params: 'any' } },
  sorts: { fields: 'sortOptions', values: 'field', shell: '[{ "|" }]' },
  sortOptions: { keys: { order: 'order', missing: 'text', mode: 'text', unmapped_type: 'text' }, values: ['asc', 'desc'], shell: TEXT },
  highlight: { keys: { fields: 'highlightFields', pre_tags: 'list', post_tags: 'list' } },
  highlightFields: { fields: 'nothing' },
  aggs: { names: 'agg' },
  agg: {
    keys: {
      terms: 'termsAgg', date_histogram: 'dateAgg', histogram: 'histogramAgg', range: 'rangeAgg', ...each(METRICS, 'withField'),
      filter: 'query', nested: 'nestedAgg', top_hits: 'search', composite: 'any', aggs: 'aggs'
    }
  },
  termsAgg: { keys: { field: 'field', size: 'any', order: 'any', missing: 'text', min_doc_count: 'any', include: 'text', exclude: 'text' } },
  dateAgg: { keys: { field: 'field', calendar_interval: 'interval', fixed_interval: 'text', format: 'text', time_zone: 'text', min_doc_count: 'any' } },
  interval: { values: ['minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'], shell: TEXT },
  histogramAgg: { keys: { field: 'field', interval: 'any', min_doc_count: 'any' } },
  rangeAgg: { keys: { field: 'field', ranges: 'list' } },
  nestedAgg: { keys: { path: 'field' } },
  create: { keys: { mappings: 'mapping', settings: 'settings', aliases: 'any' } },
  mapping: { keys: { properties: 'properties', dynamic: 'dynamic', _source: 'any', dynamic_templates: 'list' } },
  dynamic: { values: ['true', 'false', 'strict'], shell: '|' },
  properties: { names: 'fieldDef' },
  fieldDef: {
    keys: {
      type: 'fieldType', fields: 'properties', properties: 'properties', index: 'bool', doc_values: 'bool', store: 'bool', analyzer: 'text',
      search_analyzer: 'text', format: 'text', ignore_above: 'any', copy_to: 'field', null_value: 'any', dimension: 'any', path: 'field'
    }
  },
  fieldType: { values: FIELD_TYPES.split(' '), shell: TEXT },
  settings: {
    keys: {
      index: 'settings', number_of_shards: 'any', number_of_replicas: 'any', refresh_interval: 'text', max_result_window: 'any', knn: 'bool',
      analysis: 'any', default_pipeline: 'text', codec: 'text'
    }
  },
  aliasActions: { keys: { actions: 'aliasList' } },
  aliasList: { keys: each('add remove', 'aliasAction'), shell: '[\n  { "|" }\n]' },
  aliasAction: { keys: { index: 'index', alias: 'text', is_write_index: 'bool', filter: 'query' } },
  reindex: { keys: { source: 'reindexFrom', dest: 'reindexTo', conflicts: 'text', script: 'script' } },
  reindexFrom: { keys: { index: 'index', query: 'query', _source: 'fieldList', size: 'any' } },
  reindexTo: { keys: { index: 'index', op_type: 'text', pipeline: 'text' } }
}
NODES.queries.keys = NODES.query.keys

const RAW = /^(true|false|null|-?\d+(\.\d+)?)$/
/**
 * Options at a place, from the node `root` the text starts in. `want` names values to look up for `field`.
 * @param {Place} place @param {string} root @param {Item[]} fields
 * @returns {{ options: Option[], want: 'value' | 'index' | null, field: string }}
 */
export function optionsAt(place, root, fields) {
  /** @type {Node | undefined} */
  let node = NODES[root]
  let field = ''
  for (const key of place.path) {
    const known = node?.keys?.[key]
    if (!known && node?.fields) field = key
    node = NODES[known ?? node?.fields ?? node?.names ?? '']
  }
  const listed = fields.map((item) => ({ item, detail: item.type }))
  if (!node) return { options: [], want: null, field }
  if (place.role === 'key') {
    const start = (/** @type {string} */ name) => {
      const next = NODES[name]
      return next.shell ?? OBJECT
    }
    return {
      options: [
        ...Object.entries(node.keys ?? {}).map(([label, name]) => ({ label, detail: '', insert: start(name) })),
        ...(node.fields ? listed.filter(({ item }) => item.type !== 'object').map(({ item, detail }) => ({ label: item.path, detail, insert: start(node?.fields ?? '') })) : [])
      ],
      want: null,
      field
    }
  }
  const { values } = node
  if (values === 'field') return { options: listed.map(({ item, detail }) => ({ label: item.path, detail, insert: '' })), want: null, field }
  if (Array.isArray(values)) return { options: values.map((label) => ({ label, detail: '', insert: '' })), want: null, field }
  return { options: [], want: values ?? null, field }
}
/** Whether a value stands without quotes. A field that holds text keeps them. */
export const isRaw = (/** @type {string} */ value, /** @type {Item | undefined} */ item = undefined) =>
  RAW.test(value) && (!item || !/^(text|keyword|wildcard|constant_keyword)$/.test(item.type))

/** What a request's body holds, or null when unknown. */
export function rootOf(/** @type {string} */ method, /** @type {string} */ path) {
  const place = path.split('?')[0].replace(/^\/+|\/+$/g, '')
  if (/(^|\/)(_search|_count|_delete_by_query|_update_by_query|_explain\/[^/]+|_validate\/query)$/.test(place)) return 'search'
  if (/\/_mappings?$/.test(place)) return 'mapping'
  if (/(^|\/)_settings$/.test(place)) return 'settings'
  if (place === '_aliases') return 'aliasActions'
  if (place === '_reindex') return 'reindex'
  return method === 'PUT' && /^[^_/][^/]*$/.test(place) ? 'create' : null
}

const CLUSTER = [
  'GET _cat/indices?v&s=index', 'GET _cat/aliases?v', 'GET _cat/shards?v', 'GET _cat/nodes?v', 'GET _cat/health?v', 'GET _cat/allocation?v',
  'GET _cat/count?v', 'GET _cat/templates?v', 'GET _cat/plugins?v', 'GET _cat/thread_pool?v', 'GET _cat/recovery?v', 'GET _cat/pending_tasks?v',
  'GET _cluster/health', 'GET _cluster/state', 'GET _cluster/stats', 'GET PUT _cluster/settings', 'GET _cluster/allocation/explain', 'POST _cluster/reroute',
  'GET _nodes', 'GET _nodes/stats', 'GET _nodes/hot_threads', 'GET _tasks?detailed', 'GET _stats', 'GET _resolve/index/*',
  'GET POST _search', 'GET POST _count', 'GET POST _msearch', 'POST _bulk', 'GET POST _mget', 'POST _reindex?wait_for_completion=false', 'POST _aliases', 'GET _alias',
  'GET POST _analyze', 'GET PUT DELETE _index_template/', 'GET PUT DELETE _component_template/', 'GET PUT DELETE _ingest/pipeline/', 'POST _ingest/pipeline/_simulate',
  'GET PUT DELETE _search/pipeline/', 'GET PUT DELETE _snapshot/', 'GET PUT DELETE _scripts/', 'POST _refresh', 'POST _plugins/_sql', 'POST _plugins/_ppl', 'GET _plugins/_ism/policies'
]
const INDEX = [
  'GET POST _search', 'GET POST _count', 'GET PUT _mapping', 'GET PUT _settings', 'GET POST PUT DELETE _doc/', 'PUT _create/', 'POST _update/', 'GET _source/',
  'POST _bulk', 'GET POST _msearch', 'GET POST _mget', 'POST _update_by_query', 'POST _delete_by_query', 'GET _stats', 'GET _alias', 'PUT DELETE _alias/',
  'GET POST _analyze', 'POST _refresh', 'POST _flush', 'POST _forcemerge', 'POST _open', 'POST _close', 'GET _segments', 'GET _recovery', 'GET POST _explain/',
  'GET POST _validate/query', 'GET _field_caps?fields=*', 'POST _cache/clear', 'PUT _clone/', 'PUT _shrink/', 'PUT _split/'
]
export const METHODS = ['GET', 'POST', 'PUT', 'DELETE', 'HEAD', 'PATCH']
const forMethod = (/** @type {string[]} */ list, /** @type {string} */ method) =>
  list.map((line) => line.split(' ')).filter((parts) => parts.includes(method === 'HEAD' ? 'GET' : method)).map((parts) => parts.at(-1) ?? '')

/**
 * Options on a request's first line, for the text before the cursor.
 * @param {string} line @param {{ index: string, aliases: string[] }[]} indexes
 * @returns {{ from: number, options: { label: string, detail: string, more: boolean }[] } | null} `more` marks one to carry on from
 */
export function requestOptions(line, indexes) {
  if (/^\s*[a-z]*$/i.test(line)) {
    return { from: line.length - line.trimStart().length, options: METHODS.map((label) => ({ label, detail: '', more: true })) }
  }
  const match = /^(\s*([a-z]+)\s+\/?)(\S*)$/i.exec(line)
  if (!match || match[3].includes('?')) return null
  const [, before, name, path] = match
  const method = name.toUpperCase()
  const slash = path.indexOf('/')
  if (slash > 0 && path[0] !== '_') {
    return { from: before.length + slash + 1, options: forMethod(INDEX, method).map((label) => ({ label, detail: '', more: false })) }
  }
  const names = [
    ...indexes.map((item) => ({ label: item.index, detail: 'index', more: true })),
    ...[...new Set(indexes.flatMap((item) => item.aliases))].map((label) => ({ label, detail: 'alias', more: true }))
  ].sort((a, b) => Number(a.label[0] === '.') - Number(b.label[0] === '.') || a.label.localeCompare(b.label))
  return { from: before.length, options: [...names, ...forMethod(CLUSTER, method).map((label) => ({ label, detail: '', more: false }))] }
}
