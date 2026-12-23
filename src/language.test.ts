import { assert, test } from 'orca/testing'
import { add, around, clauseText, parse, placeIn, quote, toQuery } from '../panel/language.js'
import { fieldsOf } from '../panel/text.js'

const fields = fieldsOf({
  properties: {
    title: { type: 'text' }, tag: { type: 'keyword' }, year: { type: 'integer' }, big: { type: 'long' }, added: { type: 'date' }, open: { type: 'boolean' },
    spot: { type: 'geo_point' }, author: { properties: { name: { type: 'keyword' } } },
    parts: { type: 'nested', properties: { name: { type: 'keyword' }, size: { type: 'integer' } } }
  }
})
const query = (text: string) => {
  const { tree, problems } = parse(text, fields)
  assert.deepEqual(problems, [], text)
  return toQuery(tree)
}
const problem = (text: string) => parse(text, fields).problems.map((one) => one.message).join(' ')
const tag = (value: string) => ({ term: { tag: { value, case_insensitive: true } } })
const word = (text: string) => ({ multi_match: { query: text, lenient: true } })

test('reads words, conditions and comparisons', () => {
  assert.deepEqual(query(''), { match_all: {} })
  assert.deepEqual(query('cast iron'), { bool: { must: [word('cast'), word('iron')] } })
  assert.deepEqual(query('"cast iron"'), { multi_match: { query: 'cast iron', lenient: true, type: 'phrase' } })
  assert.deepEqual(query('tag: a'), tag('a'))
  assert.deepEqual(query('TAG:a'), tag('a'))
  assert.deepEqual(query('title:"cast iron"'), { match_phrase: { title: 'cast iron' } })
  assert.deepEqual(query('year >= 1990'), { range: { year: { gte: 1990 } } })
  assert.deepEqual(query('year:>1990'), { range: { year: { gt: 1990 } } })
  assert.deepEqual(query('year: 1990..2000'), { range: { year: { gte: 1990, lte: 2000 } } })
  assert.deepEqual(query('year: 1990..'), { range: { year: { gte: 1990 } } })
  assert.deepEqual(query('added >= now-7d'), { range: { added: { gte: 'now-7d' } } })
  assert.deepEqual(query('open: true'), { term: { open: true } })
  assert.deepEqual(query('tag: *'), { exists: { field: 'tag' } })
  assert.deepEqual(query('tag: a*b?'), { wildcard: { tag: { value: 'a*b\\?', case_insensitive: true } } })
  assert.deepEqual(query('big: 12345678901234567890'), { term: { big: '12345678901234567890' } })
})

test('reads and, or, not and brackets', () => {
  const or = (...should: any[]) => ({ bool: { should, minimum_should_match: 1 } })
  assert.deepEqual(query('tag: a or tag: b year: 1'), or(tag('a'), { bool: { must: [tag('b'), { term: { year: 1 } }] } }))
  assert.deepEqual(query('(tag: a OR tag: b) and year: 1'), { bool: { must: [or(tag('a'), tag('b')), { term: { year: 1 } }] } })
  assert.deepEqual(query('tag: (a or b)'), or(tag('a'), tag('b')))
  for (const text of ['not tag: a', '-tag: a', 'tag != a', 'not (tag: a)']) assert.deepEqual(query(text), { bool: { must_not: [tag('a')] } }, text)
  assert.deepEqual(query('not not tag: a'), tag('a'))
  assert.deepEqual(query('year: 1 not tag: a'), { bool: { must: [{ term: { year: 1 } }], must_not: [tag('a')] } })
})

test('matches conditions on a nested list against one item', () => {
  assert.deepEqual(query('parts.name: lid parts.size > 3'), {
    nested: { path: 'parts', query: { bool: { must: [{ term: { 'parts.name': { value: 'lid', case_insensitive: true } } }, { range: { 'parts.size': { gt: 3 } } }] } } }
  })
})

test('leaves out what is half-written', () => {
  for (const text of ['tag:', 'tag: a and', 'tag: a or', 'tag: a not', 'tag: a (', '(tag: a', 'tag: a year ', 'tag: a year >', 'tag: (a', 'year > tag: a', 'tag: (a or', 'tag: a and year:']) {
    assert.deepEqual(query(text), tag('a').term.tag.value === 'a' && text === 'tag:' ? { match_all: {} } : tag('a'), text)
  }
  for (const text of ['(', '"', '((', 'not', '-', '- a (', ')(', ':', '!', '!=', 'a:b:c', 'tag: (', 'tag: ((', 'tag: (>', '..', 'year: ..', '\\', '"\\']) parse(text, fields)
})

test('explains what is wrong', () => {
  assert.match(problem('tga: x'), /no field named tga/)
  assert.match(problem('name: x'), /Did you mean author\.name/)
  assert.match(problem('author: x'), /such as author\.name/)
  assert.match(problem('year: soon'), /number/)
  assert.match(problem('open: maybe'), /true or false/)
  assert.match(problem('title > a'), /cannot be compared/)
  assert.match(problem('spot: here'), /any value/)
  assert.match(problem('tag: a)'), /closes nothing/)
  assert.equal(problem('http://example.com/a at 10:30'), '')
})

test('values read back as themselves', () => {
  for (const value of ['a', 'New York', 'say "hi"', 'back\\slash', 'or', 'a*b', '-x', '1..2', 'http://a.b/c?d=(e)', '>5', '', '(odd) a.b', '*']) {
    const { clauses, problems } = parse(`${clauseText('tag', value)} `, fields)
    assert.deepEqual([clauses[0]?.values[0]?.text, clauses.length, problems.length], [value, 1, 0], quote(value))
    if (value) assert.deepEqual(query(clauseText('tag', value)), tag(value))
  }
  assert.equal(quote('-5'), '-5')
})

test('knows where the cursor is', () => {
  const at = (marked: string) => {
    const pos = marked.indexOf('|')
    const text = marked.replace('|', '')
    const { kind, typed, item, from, to } = placeIn(parse(text, fields), text, pos, fields)
    return [kind, typed, item?.path ?? '', text.slice(from, to)]
  }
  assert.deepEqual(at('|'), ['start', '', '', ''])
  assert.deepEqual(at('tag: a ye|'), ['start', 'ye', '', 'ye'])
  assert.deepEqual(at('year |'), ['operator', '', 'year', ''])
  assert.deepEqual(at('tag: |'), ['value', '', 'tag', ''])
  assert.deepEqual(at('tag:|'), ['value', '', 'tag', ''])
  assert.deepEqual(at('tag: as|imov x'), ['value', 'as', 'tag', 'asimov'])
  assert.deepEqual(at('tag: "new y|'), ['value', 'new y', 'tag', '"new y'])
  assert.deepEqual(at('tag: (a or b|)'), ['value', 'b', 'tag', 'b'])
  assert.deepEqual(at('tag: (a or |)'), ['value', '', 'tag', ''])
  assert.deepEqual(at('year: 1990..19|'), ['value', '19', 'year', '19'])
  assert.deepEqual(at('tag: a |'), ['start', '', '', ''])
})

test('narrows suggestions by what else must match', () => {
  const rest = (text: string, pos: number) => toQuery(around(parse(text, fields).tree, pos))
  assert.deepEqual(rest('(tag: a or tag: b) year: 1', 7), { term: { year: 1 } })
  assert.deepEqual(rest('tag: a or tag: b', 6), { match_all: {} })
  assert.deepEqual(rest('tag: a ', 7), tag('a'))
})

test('adds conditions that must also match', () => {
  assert.equal(add('', 'tag: a', fields), 'tag: a ')
  assert.equal(add('year: 1 ', 'tag: a', fields), 'year: 1 tag: a ')
  assert.equal(add('year: 1 or year: 2', 'tag: a', fields), '(year: 1 or year: 2) tag: a ')
  assert.equal(add('tag: a ', 'tag: a', fields), 'tag: a ')
})
