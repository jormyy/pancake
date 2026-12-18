import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import process from 'node:process'

// Exceptions require an advisory id, package, reason, dropWhen condition and review date.
const ACCEPTED = []

const GATED_SEVERITIES = new Set(['high', 'critical'])

const runAudit = async () => {
  try {
    const { stdout } = await promisify(execFile)('npm', ['audit', '--json'], {
      maxBuffer: 32 * 1024 * 1024,
    })
    return JSON.parse(stdout)
  } catch (error) {
    if (typeof error?.stdout === 'string' && error.stdout.trim()) return JSON.parse(error.stdout)
    throw new Error(`npm audit did not produce a report: ${error?.message ?? error}`)
  }
}

const collectAdvisories = (report) => {
  const found = new Map()
  for (const vulnerability of Object.values(report.vulnerabilities)) {
    for (const via of vulnerability.via ?? []) {
      if (typeof via === 'string' || !GATED_SEVERITIES.has(via.severity)) continue
      const id = via.url?.split('/').pop()
      if (!id) throw new Error(`Missing advisory ID for ${via.name} (${via.severity})`)
      if (!found.has(id)) found.set(id, { id, package: via.name, title: via.title, severity: via.severity })
    }
  }
  return found
}

const report = await runAudit()
if (report.error || !report.vulnerabilities || !report.metadata?.vulnerabilities) {
  throw new Error('npm audit did not return a vulnerability report')
}
const found = collectAdvisories(report)
const acceptedById = new Map(ACCEPTED.map((entry) => [entry.id, entry]))

const unaccepted = [...found.values()].filter((advisory) => !acceptedById.has(advisory.id))
const stale = ACCEPTED.filter((entry) => !found.has(entry.id))

for (const advisory of unaccepted) {
  console.error(`unaccepted ${advisory.severity} advisory: ${advisory.package} — ${advisory.title} (${advisory.id})`)
}
for (const entry of stale) {
  console.error(`accepted advisory ${entry.id} (${entry.package}) no longer appears — remove it from ACCEPTED`)
}

if (unaccepted.length > 0 || stale.length > 0) {
  console.error(`\n${unaccepted.length} unaccepted, ${stale.length} stale. See scripts/check-dependency-audit.mjs.`)
  process.exit(1)
}

const counts = report.metadata.vulnerabilities
console.log(
  `Dependency audit passed: ${found.size} accepted high/critical advisories. `
  + `Full tree: ${counts.critical} critical, ${counts.high} high, ${counts.moderate} moderate.`,
)
