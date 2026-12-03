import { command } from './process.mjs'
import { project } from './common.mjs'

export async function sql(statement, { input = '', measured = false } = {}) {
  const result = await command('docker', ['exec', '-i', `supabase_db_${project}`, 'psql', '-XqAt', '-U', 'supabase_admin', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'], {
    input: `${measured ? '' : "SET application_name = 'perf-lab-observer'; SET pg_stat_statements.track = 'none';\n"}${statement}\n${input ?? ''}`,
    timeout: 240000, label: 'local database operation; SQL output withheld',
  })
  return result.stdout.trim()
}
