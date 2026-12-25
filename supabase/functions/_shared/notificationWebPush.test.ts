import type { VapidKeys, WebPushResult, WebPushSubscription } from './webPush.ts'
import { createWebPushFanout, notificationUrl, type WebPushFanoutMessage, webPushPayload } from './webPushDelivery.ts'

const assert = (condition: unknown, message: string): void => {
  if (!condition) throw new Error(message)
}

const KEYS: VapidKeys = { publicKey: 'pub', privateKey: 'priv', subject: 'mailto:ops@pancake.test' }
const sub = (userId: string, endpoint: string) => ({ user_id: userId, endpoint, p256dh: 'p', auth: 'a', updated_at: '2026-01-01T00:00:00Z' })
const message = (userId: string, overrides: Partial<WebPushFanoutMessage> = {}): WebPushFanoutMessage => ({
  userId,
  title: 'Trade accepted',
  body: 'Done',
  category: 'trade',
  ...overrides,
})

Deno.test('web push fanout delivers to every subscription and prunes gone endpoints', async () => {
  const sent: { endpoint: string; payload: unknown; urgency?: string }[] = []
  let pruned: string[] = []
  const fanout = createWebPushFanout({
    vapid: () => KEYS,
    subscriptions: async () => ({
      data: [sub('user-a', 'https://a1'), sub('user-a', 'https://a2'), sub('user-b', 'https://b1')],
      error: null,
    }),
    prune: async (endpoints) => {
      pruned = endpoints.map((entry) => entry.endpoint)
      return { error: null }
    },
    send: async (subscription: WebPushSubscription, payload, _keys, options): Promise<WebPushResult> => {
      sent.push({ endpoint: subscription.endpoint, payload, urgency: options?.urgency })
      return subscription.endpoint === 'https://a2' ? { outcome: 'gone', status: 410 } : { outcome: 'sent' }
    },
  })

  const summary = await fanout([message('user-a'), message('user-b', { category: 'draft' }), message('user-c')])
  assert(summary.sent === 2 && summary.pruned === 1 && summary.failed === 0, `unexpected summary ${JSON.stringify(summary)}`)
  assert(sent.length === 3, `expected 3 sends, got ${sent.length}`)
  assert(pruned.length === 1 && pruned[0] === 'https://a2', 'gone endpoint was not pruned')
  assert(sent.find((entry) => entry.endpoint === 'https://b1')?.urgency === 'high', 'draft pushes should be high urgency')
  assert((sent[0].payload as { url: string }).url === '/trades', 'a trade push should open the trades tab')
})

Deno.test('web push fanout reports retryable configuration and lookup failures', async () => {
  let looked = false
  const disabled = createWebPushFanout({
    vapid: () => null,
    subscriptions: async () => {
      looked = true
      return { data: [], error: null }
    },
    prune: async () => ({ error: null }),
  })
  const idle = await disabled([message('user-a')])
  assert(idle.sent === 0 && idle.failed === 1 && idle.results[0].status === 'failed' && !looked, 'missing keys must leave the notification retryable')

  const broken = createWebPushFanout({
    vapid: () => KEYS,
    subscriptions: async () => ({ data: null, error: { message: 'db down' } }),
    prune: async () => ({ error: null }),
  })
  assert((await broken([message('user-a')])).failed === 1, 'lookup failure should be reported, not thrown')

  const flaky = createWebPushFanout({
    vapid: () => KEYS,
    subscriptions: async () => ({ data: [sub('user-a', 'https://a1')], error: null }),
    prune: async () => { throw new Error('should not prune') },
    send: async () => { throw new Error('sender exploded') },
  })
  const contained = await flaky([message('user-a')])
  assert(contained.sent === 0 && contained.failed === 1, 'throwing sender should be contained and counted')
})

Deno.test('web push payload carries the notification copy, its screen and its recipient', () => {
  const payload = webPushPayload({ userId: 'user-a', title: 'Trade offered', body: 'Team B sent you a trade.', category: 'trade',
    data: { tradeId: 'trade-1', leagueId: 'league-1', notificationEvent: 'trade_offered' } })
  const url = '/trades?tab=offers&tradeId=trade-1&league=league-1'
  assert(JSON.stringify(payload) === JSON.stringify({ title: 'Trade offered', body: 'Team B sent you a trade.', url, tag: url, userId: 'user-a' }),
    `unexpected payload ${JSON.stringify(payload)}`)
})

Deno.test('web push payload clips long copy under the encrypted size limit', () => {
  const payload = webPushPayload({ userId: 'user-a', title: 'T'.repeat(500), body: 'B'.repeat(5000), category: 'activity' })
  assert([...payload.title].length === 120 && [...payload.body].length === 600 && payload.body.endsWith('…'), 'long copy was not clipped')
  assert(new TextEncoder().encode(JSON.stringify(payload)).length < 3993, 'clipped payload must fit the web push limit')
})

Deno.test('notification links open the screen for each kind of notification', () => {
  const cases: [Parameters<typeof notificationUrl>, string][] = [
    [['trade', { tradeId: 't1', leagueId: 'l1' }], '/trades?tab=offers&tradeId=t1&league=l1'],
    [['trade', { tradeId: 't1', leagueId: 'l1', reasons: [], notificationEvent: 'trade_needs_attention' }], '/trades?tab=offers&tradeId=t1&league=l1'],
    [['trade', { tradeId: 't1', leagueId: 'l1', reason: 'failed', notificationEvent: 'trade_completion_failed' }], '/trades?tab=offers&tradeId=t1&league=l1'],
    [['activity', { tradeId: 't1', leagueId: 'l1' }], '/trades?tab=offers&tradeId=t1&league=l1'],
    [['trade', { leagueId: 'l1' }], '/trades?league=l1'],
    [['matchup', { matchupId: 'm1', leagueId: 'l1' }], '/matchup?matchupId=m1&league=l1'],
    [['draft', { draftId: 'd1', leagueId: 'l1' }], '/draft?league=l1'],
    [['draft', { draftId: 'd1', playerId: 'p1', pickId: 'pk1', leagueId: 'l1', notificationEvent: 'rookie_draft_pick' }], '/draft?league=l1'],
    [['waiver', { leagueId: 'l1' }], '/players?section=waivers&league=l1'],
    [['trade', { claimId: 'c1', leagueId: 'l1', notificationEvent: 'trade_claim_cancelled' }], '/players?section=waivers&league=l1'],
    [['trade', { claimId: 'c1' }], '/players?section=waivers'],
    [['playoff', { leagueSeasonId: 's1', leagueId: 'l1' }], '/league?tab=bracket&league=l1'],
    [['playoff', { matchupId: 'm1', leagueId: 'l1' }], '/league?tab=bracket&league=l1'],
    [['lineup', { leagueId: 'l1' }], '/lineup?league=l1'],
    [['activity', { playerId: 'p 1', leagueId: 'l1' }], '/player/p%201?league=l1'],
    [['activity', {}], '/'],
    [['activity', { tradeId: 42, leagueId: '' }], '/'],
  ]
  for (const [args, expected] of cases) {
    const actual = notificationUrl(...args)
    assert(actual === expected, `${JSON.stringify(args)} opened ${actual}, expected ${expected}`)
  }
})

Deno.test('partial device delivery completes the message without retrying successful devices', async () => {
  const fanout = createWebPushFanout({
    vapid: () => KEYS,
    subscriptions: async () => ({ data: [sub('user-a', 'sent'), sub('user-a', 'retry'), sub('user-b', 'gone')], error: null }),
    prune: async () => ({ error: null }),
    send: async subscription => subscription.endpoint === 'sent' ? { outcome: 'sent' }
      : subscription.endpoint === 'gone' ? { outcome: 'gone', status: 410 }
      : { outcome: 'failed', retryable: true, status: 503, message: 'Temporary outage' },
  })
  const summary = await fanout([message('user-a'), message('user-b'), message('user-c')])
  assert(summary.results[0].status === 'sent', 'partial success must complete the message to avoid duplicate pushes')
  assert(summary.failed === 1 && summary.sent === 1, 'device failures must remain visible in delivery totals')
  assert(summary.results[1].status === 'gone', 'gone recipient must complete')
  assert(summary.results[2].status === 'no_subscription', 'absent recipient must complete')
})
