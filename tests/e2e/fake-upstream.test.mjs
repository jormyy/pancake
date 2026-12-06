import assert from 'node:assert/strict'
import test from 'node:test'
import { createFakeUpstreamServer } from './fake-upstream.mjs'

const withServer = async (run) => {
  const fake = createFakeUpstreamServer()
  const server = await fake.listen(0)
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('fake upstream did not bind a TCP port')
  try {
    await run({ fake, base: `http://127.0.0.1:${address.port}` })
  } finally {
    await fake.close()
  }
}

test('fake upstream serves the ESPN NBA news endpoint', async () => {
  await withServer(async ({ base }) => {
    const response = await fetch(`${base}/apis/site/v2/sports/basketball/nba/news?limit=50`)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { articles: [] })
  })
})

test('fake upstream keeps the admin status shape while serving news', async () => {
  await withServer(async ({ base }) => {
    const news = await fetch(`${base}/apis/site/v2/sports/basketball/nba/news?limit=50`)
    assert.equal(news.status, 200)
    const status = await fetch(`${base}/admin/status`)
    assert.equal(status.status, 200)
    const body = await status.json()
    assert.deepEqual(Object.keys(body).sort(), ['hits', 'pushes'])
    assert.deepEqual(Object.keys(body.hits).sort(), ['nbaCdn', 'push', 'sleeper'])
  })
})
