export type AsyncJob = () => Promise<void>

export async function runBounded(jobs: AsyncJob[], concurrency: number): Promise<void> {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError('concurrency must be a positive integer')
  }

  let next = 0
  const failures: unknown[] = []
  const workers = Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
    while (next < jobs.length) {
      const job = jobs[next++]
      try {
        await job()
      } catch (error) {
        failures.push(error)
      }
    }
  })
  await Promise.all(workers)
  if (failures.length > 0) {
    throw new AggregateError(failures, `${failures.length} bounded job${failures.length === 1 ? '' : 's'} failed`)
  }
}

/** Shares `limit` places between every call given to it; a call past the limit waits for a free place. */
export function limitCalls(limit: number): <T>(call: () => PromiseLike<T>) => Promise<T> {
  let running = 0
  const waiting: (() => void)[] = []
  return async call => {
    if (running < limit) running++
    else await new Promise<void>(resolve => waiting.push(resolve))
    try {
      return await call()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else running--
    }
  }
}
