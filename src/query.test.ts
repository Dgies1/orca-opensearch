import { assert, test } from 'orca/testing'
import { problemOf, rank, sourceOf, valuesIn, valuesQuery } from '../panel/query.js'
import { fieldsOf } from '../panel/text.js'

const fields = fieldsOf({
  properties: {
    title: { type: 'text', fields: { raw: { type: 'keyword' } } }, notes: { type: 'text' }, tag: { type: 'keyword' }, added: { type: 'date' },
    odd: { type: 'date', format: 'dd/MM/yyyy' }, parts: { type: 'nested', properties: { name: { type: 'keyword' } } }
  }
})
const field = (path: string) => fields.find((item) => item.path === path)!

test('knows what a field cannot take', () => {
  for (const value of ['2024', '2024-01', '2024-01-31', '2024-01-31T10:00:00Z', 'now-7d/d', '']) assert.equal(problemOf(field('added'), value), '', value)
  for (const value of ['2024-', '2024-1', 'nowish']) assert.match(problemOf(field('added'), value), /date/, value)
  assert.equal(problemOf(field('odd'), '31/01/2024'), '')
  assert.equal(problemOf({ ...field('tag'), type: 'ip' }, '10.0.0.0/8'), '')
  assert.match(problemOf({ ...field('tag'), type: 'ip' }, '10.0'), /address/)
})

test('suggests fields and values', () => {
  assert.deepEqual(rank(fields, 'name').map((item) => item.path), ['parts.name'])
  assert.equal(rank(fields, 'T')[0]?.path, 'title')
  assert.equal(sourceOf(field('title'), fields)?.path, 'title.raw')
  assert.equal(sourceOf(field('notes'), fields), null)
  assert.equal((valuesQuery(field('tag'), 'a.1') as any).aggs.values.terms.include, '[aA]\\.1.*')
  assert.equal((valuesQuery(field('tag'), 'a', true) as any).aggs.values.terms.include, '.*[aA].*')
  assert.equal((valuesQuery(field('parts.name'), '') as any).aggs.in.nested.path, 'parts')
  assert.deepEqual((valuesQuery(field('tag'), 'x', false, { term: { year: 1 } }) as any).query.bool.filter[0], { term: { year: 1 } })
  const answer = { aggregations: { values: { buckets: [{ key: 1990, doc_count: 2 }, { key: 1, key_as_string: 'true', doc_count: 1 }, { key: 2 ** 60, doc_count: 1 }] } } }
  assert.deepEqual(valuesIn(answer, '').map((item) => item.value), ['1990', 'true'])
  assert.deepEqual(valuesIn(answer, '19').map((item) => item.value), ['1990'])
})
