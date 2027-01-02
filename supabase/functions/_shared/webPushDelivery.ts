import { runBounded } from './runBounded.ts'
import { sendWebPush, type VapidKeys, type WebPushResult, type WebPushSubscription } from './webPush.ts'

const WEB_PUSH_CONCURRENCY = 6

type WebPushCategory = import('./notificationsPreferences.ts').NotificationCategory | 'activity'

export type WebPushFanoutMessage = {
  userId: string
  target?: WebPushSubscription
  title: string
  body: string
  data?: Record<string, unknown>
  category: WebPushCategory
  /** This user's subscriptions, when the caller has just read them. */
  subscriptions?: StoredSubscription[]
}

type WebPushUserResult = { userId: string } & (
  | { status: 'sent' | 'no_subscription' | 'gone' }
  | { status: 'failed'; retryable: boolean; error: string }
)

type WebPushFanoutSummary = { sent: number; pruned: number; failed: number; results: WebPushUserResult[] }

export type WebPushFanout = (messages: WebPushFanoutMessage[]) => Promise<WebPushFanoutSummary>

export type WebPushSnapshot = { endpoint: string; user_id: string; updated_at: string }
export type StoredSubscription = WebPushSubscription & WebPushSnapshot
type LookupError = { message: string }

type WebPushFanoutDependencies = {
  vapid: () => VapidKeys | null
  subscriptions: (userIds: string[]) => Promise<{ data: StoredSubscription[] | null; error: LookupError | null }>
  prune: (subscriptions: WebPushSnapshot[]) => Promise<{ error: LookupError | null; count?: number }>
  send?: (subscription: WebPushSubscription, payload: unknown, keys: VapidKeys, options: Parameters<typeof sendWebPush>[3]) => Promise<WebPushResult>
}

// Long announcements must stay under the encrypted payload limit.
const clip = (text: string, max: number) => [...text.trim()].length > max ? [...text.trim()].slice(0, max - 1).join('') + '…' : text.trim()
const id = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null

// The screen a tap should open. `league` lets the app switch to the notification's league first.
export function notificationUrl(category: WebPushCategory, data: Record<string, unknown> = {}) {
  const query = new URLSearchParams()
  let path = '/'
  const tradeId = id(data.tradeId)
  const matchupId = id(data.matchupId)
  const playerId = id(data.playerId)
  // Trade links start on Offers; the trades screen moves to History for a finished trade.
  if (tradeId) { path = '/trades'; query.set('tab', 'offers'); query.set('tradeId', tradeId) }
  else if (data.notificationEvent === 'commissioner_announcement') { path = '/league'; query.set('tab', 'history') }
  else if (category === 'playoff') { path = '/league'; query.set('tab', 'bracket') }
  else if (matchupId) { path = '/matchup'; query.set('matchupId', matchupId) }
  else if (category === 'draft' || id(data.draftId)) path = '/draft'
  // A waiver claim cancelled by a trade is filed under trades but belongs with waivers.
  else if (category === 'waiver' || id(data.claimId)) { path = '/players'; query.set('section', 'waivers') }
  else if (category === 'trade') path = '/trades'
  else if (category === 'lineup') path = '/lineup'
  else if (playerId) path = `/player/${encodeURIComponent(playerId)}`
  const leagueId = id(data.leagueId)
  if (leagueId) query.set('league', leagueId)
  const search = query.toString()
  return search ? `${path}?${search}` : path
}

// The payload is encrypted for the subscribed browser. The worker shows the details only
// when `userId` matches the account signed in there, so a push queued before a logout or
// account switch still falls back to generic copy.
export function webPushPayload(message: Pick<WebPushFanoutMessage, 'userId' | 'title' | 'body' | 'data' | 'category'>) {
  const url = notificationUrl(message.category, message.data)
  return {
    title: clip(message.title, 120) || 'Pancake',
    body: clip(message.body, 600),
    url,
    tag: url,
    userId: message.userId,
  }
}

export function createWebPushFanout(dependencies: WebPushFanoutDependencies): WebPushFanout {
  const send = dependencies.send ?? ((subscription, payload, keys, options) => sendWebPush(subscription, payload, keys, options))

  return async (messages) => {
    const summary: WebPushFanoutSummary = { sent: 0, pruned: 0, failed: 0, results: [] }
    if (messages.length === 0) return summary
    const keys = dependencies.vapid()
    if (!keys) {
      summary.failed = messages.length
      summary.results = messages.map(({ userId }) => ({ userId, status: 'failed', retryable: true, error: 'Web push is not configured' }))
      return summary
    }

    const userIds = [...new Set(messages.filter((message) => !message.subscriptions).map((message) => message.userId))]
    let subscriptions: StoredSubscription[]
    try {
      const lookup = userIds.length ? await dependencies.subscriptions(userIds) : { data: [], error: null }
      if (lookup.error) throw new Error(lookup.error.message)
      subscriptions = lookup.data ?? []
    } catch (error) {
      console.error('Web push subscription lookup failed', error)
      summary.failed = messages.length
      summary.results = messages.map(({ userId }) => ({ userId, status: 'failed', retryable: true, error: 'Web push subscription lookup failed' }))
      return summary
    }

    const byUser = new Map<string, StoredSubscription[]>()
    for (const subscription of subscriptions) {
      const list = byUser.get(subscription.user_id) ?? []
      list.push(subscription)
      byUser.set(subscription.user_id, list)
    }

    const gone = new Map<string, WebPushSnapshot>()
    const attempts = messages.map(() => [] as WebPushResult[])
    const jobs = messages.flatMap((message, index) => (message.subscriptions ?? byUser.get(message.userId) ?? []).map((subscription) => async () => {
      const target = message.target
      if (target && (target.endpoint !== subscription.endpoint || target.p256dh !== subscription.p256dh || target.auth !== subscription.auth)) return
      if (gone.has(subscription.endpoint)) {
        attempts[index].push({ outcome: 'gone', status: 410 })
        return
      }
      let result: WebPushResult
      try {
        result = await send(subscription, webPushPayload(message), keys, {
          urgency: message.category === 'draft' ? 'high' : 'normal',
        })
      } catch (error) {
        result = { outcome: 'failed', status: null, retryable: true,
          message: error instanceof Error ? error.message : 'Web push send failed' }
      }
      attempts[index].push(result)
      if (result.outcome === 'sent') summary.sent += 1
      else if (result.outcome === 'gone') gone.set(subscription.endpoint, subscription)
      else {
        summary.failed += 1
        console.error('Web push endpoint delivery failed', { endpoint: subscription.endpoint, ...result })
      }
    }))

    await runBounded(jobs, WEB_PUSH_CONCURRENCY)
    summary.results = messages.map(({ userId }, index): WebPushUserResult => {
      const results = attempts[index]
      if (results.some((result) => result.outcome === 'sent')) return { userId, status: 'sent' }
      const failures = results.filter((result) => result.outcome === 'failed')
      if (failures.length > 0) return { userId, status: 'failed',
        retryable: failures.some((result) => result.retryable), error: failures.map((result) => result.message).join('; ') }
      return { userId, status: results.length > 0 ? 'gone' : 'no_subscription' }
    })

    if (gone.size > 0) {
      try {
        const { error, count } = await dependencies.prune([...gone.values()])
        if (error) throw new Error(error.message)
        summary.pruned = count ?? gone.size
      } catch (error) {
        console.error('Web push subscription pruning failed', error)
      }
    }
    return summary
  }
}
