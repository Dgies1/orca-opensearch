import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import { createServer } from 'node:http'
import * as main from './worker'
import { brief, normalizeUrl, onlyReads, pieces, quoteLong, target } from './opensearch'

type Seen = { method: string; url: string; auth: string | undefined; type: string | undefined; body: string }
let seen: Seen[] = []
let stop = () => {}
afterEach(() => stop())

/** A cluster that answers by `METHOD /path`, and to anything else with 404. */
async function cluster(routes: Record<string, { status?: number; body: string }> = {}): Promise<string> {
  seen = []
  const all = { 'GET /': { body: '{"version":{"number":"2.11.1"}}' }, ...routes }
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += new TextDecoder().decode(chunk)
    const { method = '', url = '', headers } = request
    seen.push({ method, url, auth: headers.authorization, type: headers['content-type'], body })
    const answer = all[`${method} ${url.split('?')[0]}`] ?? { status: 404, body: '{"error":"none"}' }
    response.writeHead(answer.status ?? 200, answer.status === 302 ? { location: '/x' } : {})
    response.end(answer.body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  stop = () => server.close()
  return `http://127.0.0.1:${server.address().port}`
}
const form = (url: string, more = {}) =>
  ({ id: null, name: 'Test', url, username: '', password: null, readOnly: false, insecure: false, ...more })

test('saves a checked connection and never returns the password', async () => {
  const url = await cluster()
  const worker = await mountWorker(main)
  const saved = await worker.request('connection.save', form(`${url}/`, { username: 'ann', password: 'pässword' }))
  assert.equal(saved.list[0]?.url, url)
  assert.equal(saved.active, saved.list[0]?.id)
  assert.equal(JSON.stringify([saved, worker.posts, worker.logs]).includes('pässword'), false)
  assert.equal(seen[0]?.auth, `Basic ${btoa(String.fromCharCode(...new TextEncoder().encode('ann:pässword')))}`)

  const id = saved.active!
  // Editing keeps the password, but not for another address.
  await worker.request('connection.save', form(url, { id, username: 'ann', name: 'New' }))
  assert.equal(seen.at(-1)?.auth, seen[0]?.auth)
  await assert.rejects(worker.request('connection.save', form('http://127.0.0.1:1', { id, username: 'ann' })), /password again/)
  const left = await worker.request('connection.delete', { id })
  assert.deepEqual(left, { active: null, list: [] })
  assert.deepEqual(worker.refusals, [])
})

test('keeps nothing when the check fails', async () => {
  const worker = await mountWorker(main)
  const tries: [{ status?: number; body: string }, RegExp][] = [
    [{ status: 401, body: 'Unauthorized' }, /rejected the username or password/],
    [{ status: 302, body: '' }, /redirects elsewhere/],
    [{ body: '<html>Dashboards</html>' }, /does not look like/]
  ]
  for (const [answer, reason] of tries) {
    const url = await cluster({ 'GET /': answer })
    await assert.rejects(worker.request('connection.save', form(url)), reason)
    stop()
  }
  await assert.rejects(worker.request('connection.save', form('http://127.0.0.1:1')), /Could not reach/)
  assert.deepEqual(await worker.request('connections.get'), { active: null, list: [] })
})

test('a read-only connection sends reads and refuses changes', async () => {
  const url = await cluster({ 'POST /a/_search': { body: '{}' }, 'GET /a/_search': { body: '{}' } })
  const worker = await mountWorker(main)
  const { active } = await worker.request('connection.save', form(url, { readOnly: true }))
  const call = (method: string, path: string, body = '') => worker.request('call', { on: active!, method, path, body: [body] })
  await call('POST', '/a/_search', '{"size":1}')
  // GET keeps its body, as OpenSearch's own examples need.
  await call('GET', 'a/_search', '{"size":2}')
  assert.deepEqual(seen.slice(1).map((item) => `${item.method} ${item.url} ${item.body}`), ['POST /a/_search {"size":1}', 'GET /a/_search {"size":2}'])
  const before = seen.length
  for (const [method, path] of [['DELETE', '/a'], ['PUT', '/a'], ['POST', '/a/_doc'], ['POST', '/a/_doc/_search'], ['POST', '/_search/../a/_close'], ['POST', '/_bulk']]) {
    await assert.rejects(call(method!, path!), /read-only/)
  }
  assert.equal(seen.length, before)
  await assert.rejects(worker.request('call', { on: 'gone', method: 'GET', path: '/' }), /was removed/)
})

test('knows which requests only read', () => {
  const sql = (query: string) => onlyReads('POST', '/_plugins/_sql', JSON.stringify({ query }))
  assert.equal(sql('SELECT 1'), true)
  assert.equal(sql('DELETE FROM a'), false)
  for (const path of ['/_msearch', '/a/_count', '/a/_explain/1', '/_ingest/pipeline/x/_simulate']) assert.equal(onlyReads('POST', path), true, path)
  for (const path of ['/a/_update_by_query', '/a/_create/_count', '/_aliases', '/_reindex', '/a/_doc%2F_search']) assert.equal(onlyReads('POST', path), false, path)
})

test('sends bulk text as lines and whole, and cuts huge answers', async () => {
  const big = JSON.stringify({ text: '"é😀'.repeat(200_000) })
  const url = await cluster({ 'POST /_bulk': { body: '{}' }, 'GET /big': { body: big }, 'GET /small': { body: '"😀"' } })
  const worker = await mountWorker(main)
  const { active: on } = await worker.request('connection.save', form(url))
  await worker.request('call', { on: on!, method: 'POST', path: '/_bulk', body: ['{"a":1}\n', '{"b":"é"}\n'] })
  assert.equal(seen.at(-1)?.type, 'application/x-ndjson')
  assert.equal(seen.at(-1)?.body, '{"a":1}\n{"b":"é"}\n')
  const answer = await worker.request('call', { on: on!, method: 'GET', path: '/big' })
  assert.equal(answer.cut, true)
  assert.equal(big.startsWith(answer.text.join('')), true)
  assert.ok(new TextEncoder().encode(JSON.stringify(answer)).length < 1024 * 1024)
  assert.ok(answer.text.every((piece) => new TextEncoder().encode(piece).length < 16_000))
  assert.deepEqual((await worker.request('call', { on: on!, method: 'GET', path: '/small' })).text, ['"😀"'])
})

test('splits text without breaking characters, and shortens embeddings', () => {
  const text = `a${'😀'.repeat(5000)}`
  const list = pieces(text)
  assert.equal(list.join(''), text)
  assert.ok(list.every((piece) => new TextDecoder().decode(new TextEncoder().encode(piece)) === piece))
  assert.deepEqual(brief({ v: Array(768).fill(0.5), s: 'x'.repeat(400), n: [1, 2] }), { v: '[768 numbers]', s: `${'x'.repeat(300)}…`, n: [1, 2] })
})

test('keeps long numbers exact in lists', () => {
  const json = '{"a":1234567890123456789,"b":-9007199254740993,"c":0.12345678901234567,"d":"1234567890123456789","e":[1.5e20,7]}'
  assert.equal(quoteLong(json), json.replace('1234567890123456789', '"1234567890123456789"').replace('-9007199254740993', '"-9007199254740993"'))
})

test('keeps requests inside the cluster address', () => {
  assert.equal(normalizeUrl(' search.test:9200/ '), 'https://search.test:9200')
  assert.equal(normalizeUrl('http://h/os/'), 'http://h/os')
  assert.throws(() => normalizeUrl('ftp://h'), /must start with/)
  assert.throws(() => normalizeUrl('https://a:b@h'), /out of the address/)
  assert.equal(target('http://h/os', '/_cat/indices?v').href, 'http://h/os/_cat/indices?v')
  assert.equal(target('http://h', '//evil.test/x').href, 'http://h/evil.test/x')
  assert.throws(() => target('http://h/os', '../other'), /leaves the cluster/)
})
