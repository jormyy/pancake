import process from 'node:process'
import { requestedTradeScenarioId } from './trade-scenario-registry.mjs'
import { isMainModule } from './is-main-module.mjs'

if (isMainModule(import.meta.url)) {
  const seasonArg = process.argv.find((arg) => arg.startsWith('--season='))
  const season = seasonArg ? Number(seasonArg.split('=')[1]) : 0
  const scenarioId = requestedTradeScenarioId(process.argv.slice(2))
  import('./browser-scenario-registry.mjs').then(({ browserScenarioById }) => (
    browserScenarioById(`trade-${scenarioId}`).run({ args: { browserFullSweep: false }, season })
  )).catch((/** @type {unknown} */ error) => {
    console.error(error)
    process.exitCode = 1
  })
}
