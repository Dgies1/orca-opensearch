import { assert, test } from 'orca/testing'
import { isRaw, optionsAt, placeAt, requestOptions, rootOf } from '../panel/complete.js'
import { fieldsOf } from '../panel/text.js'

const fields = fieldsOf({ properties: { tag: { type: 'keyword' }, year: { type: 'integer' } } })
const at = (text: string, root: string) => {
  const place = placeAt(text)
  assert.ok(place, text)
  const { options, want, field } = optionsAt(place!, root, fields)
  return { labels: options.map((option) => option.label), want, field, place: place! }
}

test('finds the place in half-written JSON', () => {
  assert.deepEqual(placeAt('{ "bool": { "must": [{ "te'), { path: ['bool', 'must'], role: 'key', typed: 'te', from: 24, quoted: true })
  assert.deepEqual(placeAt('{ "a": 1, "b": tr'), { path: ['b'], role: 'value', typed: 'tr', from: 15, quoted: false })
  assert.equal(placeAt('{ "a" '), null)
  assert.equal(placeAt('{ "source": """ a { '), null)
  assert.deepEqual(placeAt('{ "a": { "x": [1, 2] }, "')?.path, [])
})

test('suggests by place', () => {
  assert.ok(at('{ "', 'query').labels.includes('match_phrase'))
  assert.ok(at('{ "query": { "bool": { "must": [{ "term": {} }, { "', 'search').labels.includes('range'))
  assert.deepEqual(at('{ "term": { "', 'query').labels, ['tag', 'year'])
  assert.deepEqual(at('{ "range": { "year": { "g', 'query').labels.slice(0, 2), ['gte', 'lte'])
  assert.deepEqual(at('{ "aggs": { "mine": { "terms": { "field": "', 'search').labels, ['tag', 'year'])
  assert.deepEqual(at('{ "sort": [{ "year": "', 'search').labels, ['asc', 'desc'])
  assert.ok(at('{ "properties": { "x": { "type": "', 'mapping').labels.includes('keyword'))
  for (const text of ['{ "term": { "tag": "a', '{ "terms": { "tag": ["b", "a', '{ "match": { "tag": { "query": "a']) {
    const { want, field, place } = at(text, 'query')
    assert.deepEqual([want, field, place.typed], ['value', 'tag', 'a'], text)
  }
})

test('quotes values as their field needs', () => {
  assert.equal(isRaw('1990', fields[1]), true)
  assert.equal(isRaw('1990', fields[0]), false)
  assert.equal(isRaw('true'), true)
  assert.equal(isRaw('asc'), false)
})

test('suggests methods, indexes and endpoints', () => {
  const indexes = [{ index: '.system', aliases: [] }, { index: 'books', aliases: ['library'] }]
  const labels = (line: string) => requestOptions(line, indexes)?.options.map((option) => option.label) ?? []
  assert.ok(labels('g').includes('GET'))
  assert.deepEqual(labels('GET /').slice(0, 3), ['books', 'library', '.system'])
  assert.ok(labels('GET _cat/ind').includes('_cat/indices?v&s=index'))
  assert.equal(requestOptions('GET /books/_s', indexes)?.from, 11)
  assert.ok(labels('POST books/').includes('_delete_by_query'))
  assert.ok(!labels('GET books/').includes('_delete_by_query'))
  assert.equal(requestOptions('GET books/_search?q', indexes), null)
  assert.equal(rootOf('POST', '/books/_search?size=1'), 'search')
  assert.equal(rootOf('PUT', 'books'), 'create')
  assert.equal(rootOf('GET', '_cat/indices'), null)
})
