import assert from 'node:assert/strict'
import { computeForecast } from '../../functions/matchup-forecast/compute.ts'
import { readForecastContext } from '../../functions/matchup-forecast/wire.ts'

// psql owns the uncommitted fixtures. Run the real packed reader before returning the worker's payload for publication.
const cases = JSON.parse(process.env.FORECAST_CASES)
const results = cases.map(({ direct, prepared, packed }) => {
  const result = computeForecast(readForecastContext(packed))
  assert.deepEqual(result, computeForecast(prepared))
  assert.deepEqual(result, computeForecast({ ...direct, seasonAverages: prepared.seasonAverages }))
  return result
})
process.stdout.write(JSON.stringify(results))
