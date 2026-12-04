import assert from 'node:assert/strict'
import test from 'node:test'
import { productionJobs } from '../../scripts/season-sim/cron.mjs'

test('the work dispatcher has the matching session overlap guard', () => {
  const job = productionJobs.find(row => row.jobname === 'work-dispatcher')
  assert.equal(job?.schedule, '* * * * *')
  assert.match(job.command, /^SET statement_timeout='5s'; SET lock_timeout='250ms';/)
  assert.match(job.command, /pg_try_advisory_lock\(hashtext\('work-dispatcher'\)\)/)
  assert.match(job.command, /PERFORM public\.dispatch_work\(\)/)
})
