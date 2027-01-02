type Result<Row> = { data: Row[] | null; error: { message: string; code?: string } | null }

// Lookups made in the same turn share one query; each caller gets only its own rows. Nothing is cached, so a
// later call reads fresh rows.
export function coalesceLookup<Row>(
  fetch: (keys: string[]) => PromiseLike<Result<Row>>,
  keyOf: (row: Row) => string,
): (keys: string[]) => Promise<Result<Row>> {
  let pending: { keys: Set<string>; result: Promise<Result<Row>> } | null = null
  return async (keys) => {
    if (!keys.length) return { data: [], error: null }
    if (!pending) {
      const batch = new Set<string>()
      pending = { keys: batch, result: new Promise(resolve => setTimeout(resolve, 0)).then(() => {
        pending = null
        return fetch([...batch])
      }) }
    }
    for (const key of keys) pending.keys.add(key)
    const { data, error } = await pending.result
    const own = new Set(keys)
    return { data: data?.filter(row => own.has(keyOf(row))) ?? null, error }
  }
}
