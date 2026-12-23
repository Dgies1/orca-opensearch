import { assert, test } from 'orca/testing'
import { colours, dangerOf, fieldsOf, pretty, reasonOf, requestAt, requestsIn } from '../panel/text.js'

test('indents JSON without changing any value', () => {
  const raw = '{"id":12345678901234567890,"n":1.0,"v":[0.1,-2e5],"s":"a, {b: \\"c\\"}","o":{},"l":[{"a":[]}]}'
  const out = pretty(raw)
  assert.deepEqual(JSON.parse(out), JSON.parse(raw))
  assert.match(out, /"id": 12345678901234567890,/)
  assert.match(out, /"n": 1\.0,/)
  assert.match(out, /"v": \[0\.1, -2e5\],/)
  assert.match(out, /"o": \{\},/)
  assert.equal(pretty(out), out)
  assert.equal(colours(out).map(([, part]) => part).join(''), out)
})

test('reads console requests like Dev Tools', () => {
  const text = '# note\nGET /_cat/indices?v\n\npost books/_search\n{\n  "size": 1\n}\n# end\nPOST _bulk\n{"index":{"_index":"a"}}\n{"x":1}\nDELETE a'
  const all = requestsIn(text)
  assert.deepEqual(all.map((item) => `${item.method} ${item.path}`), ['GET /_cat/indices?v', 'POST books/_search', 'POST _bulk', 'DELETE a'])
  assert.deepEqual(JSON.parse(all[1]!.body), { size: 1 })
  assert.equal(all[2]!.body, '{"index":{"_index":"a"}}\n{"x":1}\n')
  assert.equal(requestAt(text, text.indexOf('"size"'))?.path, 'books/_search')
  assert.equal(requestAt(text, 0)?.path, '/_cat/indices?v')
  assert.equal(requestAt('', 0), null)
  const script = requestsIn('PUT _scripts/x\n{ "source": """\n  // keep\n  DELETE me\n  say("hi")\n""" }')
  assert.equal(script.length, 1)
  assert.equal(JSON.parse(script[0]!.body).source, '  // keep\n  DELETE me\n  say("hi")')
})

test('asks before requests that destroy data', () => {
  assert.match(dangerOf('DELETE', '/books')!, /deletes books/)
  assert.match(dangerOf('POST', 'books/_delete_by_query?refresh')!, /matching document in books/)
  assert.match(dangerOf('POST', '/books/_close')!, /offline/)
  assert.equal(dangerOf('DELETE', '/_search/scroll'), null)
  assert.equal(dangerOf('POST', '/books/_search'), null)
})

test('lists fields, and offers only sortable ones for sorting', () => {
  const fields = fieldsOf({
    properties: {
      title: { type: 'text', fields: { raw: { type: 'keyword' } } },
      author: { properties: { born: { type: 'date' } } },
      parts: { type: 'nested', properties: { n: { type: 'integer' }, v: { type: 'knn_vector' } } }
    }
  })
  assert.deepEqual(fields.map((field) => field.path), ['title', 'title.raw', 'author', 'author.born', 'parts', 'parts.n', 'parts.v'])
  assert.deepEqual(fields.filter((field) => field.sortable).map((field) => field.path), ['title.raw', 'author.born'])
})

test('explains failures', () => {
  const body = JSON.stringify({ error: { root_cause: [{ reason: 'no such index [x]' }], reason: 'other' }, status: 404 })
  assert.equal(reasonOf(404, body), 'no such index [x]')
  assert.match(reasonOf(502, '<html>'), /HTTP 502/)
  assert.match(reasonOf(409, body), /changed this first/)
})
