import { strict as assert } from 'node:assert'
import { coalesceLookup } from './coalesce.ts'

Deno.test('lookups made in one turn share a query and keep their own rows', async () => {
  const queries: string[][] = []
  const lookup = coalesceLookup(async (keys: string[]) => {
    queries.push(keys)
    return { data: keys.map(id => ({ id })), error: null }
  }, row => row.id)

  const [first, second] = await Promise.all([lookup(['a', 'b']), lookup(['b', 'c'])])
  assert.deepEqual(queries, [['a', 'b', 'c']])
  assert.deepEqual([first.data, second.data], [[{ id: 'a' }, { id: 'b' }], [{ id: 'b' }, { id: 'c' }]])

  assert.deepEqual(await lookup([]), { data: [], error: null })
  await lookup(['a'])
  assert.deepEqual(queries, [['a', 'b', 'c'], ['a']])
})
