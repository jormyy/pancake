import type { supabase } from '../_shared/supabase.ts'

export const PLAYER_PAGE = 1000

type Client = Pick<typeof supabase, 'from'>

export async function fetchAllPlayers<Row extends { id: string }>(db: Client, columns: string): Promise<Row[]> {
  const rows: Row[] = []
  let after: string | null = null
  while (true) {
    let query = db.from('players').select(columns).order('id', { ascending: true }).limit(PLAYER_PAGE)
    if (after) query = query.gt('id', after)
    const { data, error } = await query
    if (error) throw error
    const page = (data ?? []) as unknown as Row[]
    rows.push(...page)
    if (page.length < PLAYER_PAGE) return rows
    after = page[page.length - 1].id
  }
}
