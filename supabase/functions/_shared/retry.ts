import { workFetch } from './workContext.ts'

type FetchRetryOptions = {
  attemptTimeoutMs?: number
  retryDelayMs?: () => number
}

function shouldRetry(res: Response): boolean {
  return !res.ok && (res.status >= 500 || res.status === 429)
}

type Attempt = { response: Response; unlink: () => void }

async function attempt(url: string | URL, init: RequestInit | undefined, timeoutMs: number | undefined): Promise<Attempt> {
  const outer = init?.signal ?? null
  if (outer?.aborted) throw outer.reason ?? new DOMException('The operation was aborted.', 'AbortError')

  const controller = new AbortController()
  const onOuterAbort = () => controller.abort(outer?.reason)
  outer?.addEventListener('abort', onOuterAbort, { once: true })
  const timer = timeoutMs == null
    ? null
    : setTimeout(() => controller.abort(new DOMException('Attempt timed out.', 'TimeoutError')), timeoutMs)
  try {
    const response = await workFetch(url, { ...init, signal: controller.signal })

    return { response, unlink: () => outer?.removeEventListener('abort', onOuterAbort) }
  } catch (error) {
    outer?.removeEventListener('abort', onOuterAbort)
    throw error
  } finally {
    if (timer != null) clearTimeout(timer)
  }
}

export async function fetchWithRetry(
  url: string | URL,
  init?: RequestInit,
  options: FetchRetryOptions = {},
): Promise<Response> {

  const timeoutMs = options.attemptTimeoutMs
  const delay = options.retryDelayMs ?? (() => 300 + Math.random() * 400)

  let firstError: unknown = null
  try {
    const first = await attempt(url, init, timeoutMs)
    if (!shouldRetry(first.response)) return first.response
    first.unlink()
    await first.response.body?.cancel()
  } catch (error) {
    firstError = error
  }

  const signal = init?.signal
  if (signal?.aborted) throw firstError ?? signal.reason

  await new Promise<void>((resolve, reject) => {
    const onAbort = () => { clearTimeout(waitTimer); reject(firstError ?? signal!.reason) }
    const waitTimer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, delay())
    signal?.addEventListener('abort', onAbort, { once: true })
  })
  return (await attempt(url, init, timeoutMs)).response
}
