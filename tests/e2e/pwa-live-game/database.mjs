import './common.mjs'
const database = await import('../../../scripts/perf-lab/database.mjs')
export const sql = database.sql
