import process from 'node:process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { isMainModule } from './is-main-module.mjs'

const attestations = JSON.parse(readFileSync(new URL('./release-history-attestations.json', import.meta.url), 'utf8'))
const asciiCompare = (left, right) => (left < right ? -1 : left > right ? 1 : 0)
const attestedAliases = new Map(attestations.aliases.map((entry) => [entry.version, entry]))
const attestedApprovedByVersion = new Map(attestations.approvedMigrations.map((entry) => [entry.version, entry]))
const attestedApprovedVersions = new Set(attestations.approvedMigrations.map(({ version }) => version))
const attestedConvergenceIndex = new Set(
  attestations.convergence.map((entry) => `${entry.name}\0${entry.identityArguments}`),
)
const attestedRedefinitions = attestations.convergenceRedefinitions ?? []
const attestedRedefinitionsValidated = (() => {
  for (const [index, redefinition] of attestedRedefinitions.entries()) {
    const keys = Object.keys(redefinition).sort().join(',')
    if (keys !== 'bodySha256,identityArguments,name,version' || !attestedApprovedVersions.has(redefinition.version) ||
        !/^[a-f0-9]{64}$/.test(redefinition.bodySha256) ||
        (index > 0 && attestedRedefinitions[index - 1].version > redefinition.version) ||
        !attestedConvergenceIndex.has(`${redefinition.name}\0${redefinition.identityArguments}`)) {
      return `Production helper convergence redefinition ${index + 1} is not attested`
    }
  }
  return null
})()
const redefinitionsByHelper = new Map()
for (const redefinition of attestedRedefinitions) {
  const key = `${redefinition.name}\0${redefinition.identityArguments}`
  const list = redefinitionsByHelper.get(key)
  if (list) list.push(redefinition)
  else redefinitionsByHelper.set(key, [redefinition])
}
const convergenceEntries = attestations.convergence.map((expected) => ({
  expected,
  key: `${expected.name}\0${expected.identityArguments}`,
  fields: Object.entries(expected).map(([field, value]) => [field, JSON.stringify(value)]),
}))
const attestedAliasSummary = attestations.aliases.map(({ version, difference }) => ({ version, difference }))

const migration = (filename) => {
  const match = filename.match(/^(\d+)_.*\.sql$/)
  if (!match) throw new Error(`Invalid migration filename: ${filename}`)
  return { filename, version: match[1], name: filename.slice(match[1].length + 1, -4) }
}

const repositoryMigrations = (filenames) => {
  const migrations = filenames.map(migration).toSorted((left, right) => asciiCompare(left.version, right.version))
  if (migrations.length === 0) throw new Error('Repository contains no migrations')
  const versions = migrations.map(({ version }) => version)
  if (new Set(versions).size !== versions.length) throw new Error('Repository contains duplicate migration versions')
  return migrations
}

export const planReleaseMigrations = (filenames, deployedVersion) => {
  if (!/^\d+$/.test(deployedVersion)) throw new Error('Deployed schema version must be numeric')
  const migrations = repositoryMigrations(filenames)
  const versions = migrations.map(({ version }) => version)
  const repositoryHead = versions.at(-1)
  if (deployedVersion > repositoryHead) throw new Error(`Deployed schema ${deployedVersion} is ahead of repository head ${repositoryHead}`)
  if (!versions.includes(deployedVersion)) throw new Error(`Deployed schema ${deployedVersion} is not present in the repository`)
  const pending = migrations.filter(({ version }) => version > deployedVersion)
  return {
    deployedVersion,
    repositoryHead,
    pendingFiles: pending.map(({ filename }) => filename),
    pendingVersions: pending.map(({ version }) => version),
  }
}

export const planReleaseMigrationsFromHistory = (filenames, deployedRows) => {
  const migrations = repositoryMigrations(filenames)
  if (!Array.isArray(deployedRows) || deployedRows.length === 0) {
    throw new Error('Production migration history is empty or unavailable')
  }
  const seen = new Set()
  const applied = deployedRows.map((row, index) => {
    const version = row?.version
    const name = row?.name
    if (typeof version !== 'string' || !/^\d+$/.test(version) || typeof name !== 'string' || name.length === 0) {
      throw new Error(`Production migration history row ${index + 1} is malformed`)
    }
    if (seen.has(version)) throw new Error(`Production migration history contains duplicate version ${version}`)
    seen.add(version)
    return { version, name }
  })
  if (applied.length > migrations.length) {
    throw new Error('Production migration history contains versions not present in the repository')
  }
  for (const [index, row] of applied.entries()) {
    const expected = migrations[index]
    if (row.version !== expected.version || row.name !== expected.name) {
      throw new Error(
        `Production migration history diverges at row ${index + 1}: ` +
        `${row.version}_${row.name} != ${expected.version}_${expected.name}`,
      )
    }
  }
  const plan = planReleaseMigrations(filenames, applied.at(-1).version)
  return { ...plan, deployedHistory: applied }
}

export const expectedConvergence = (appliedVersions) => {
  if (attestedRedefinitionsValidated) throw new Error(attestedRedefinitionsValidated)
  return convergenceEntries.map(({ expected, key }) => {
    const list = redefinitionsByHelper.get(key)
    if (!list) return expected
    let bodySha256 = null
    for (const redefinition of list) {
      if (appliedVersions.has(redefinition.version)) bodySha256 = redefinition.bodySha256
    }
    return bodySha256 === null ? expected : { ...expected, bodySha256 }
  })
}

export const planAttestedProductionMigrations = (repositoryFiles, snapshot, projectRef) => {
  if (projectRef !== attestations.projectRef) throw new Error('Unattested production project')
  if (!Array.isArray(snapshot?.history) || !Array.isArray(snapshot?.functions)) {
    throw new Error('Production history attestation is missing')
  }
  const { history } = snapshot
  const approved = attestations.approvedMigrations
  const files = repositoryFiles.toSorted((left, right) => asciiCompare(left.filename, right.filename))
  if (files.length !== attestations.baselineCount + approved.length ||
      history.length < attestations.baselineCount) {
    throw new Error('Production history is outside the audited migration range')
  }
  for (const [index, expected] of approved.entries()) {
    const file = files[attestations.baselineCount + index]
    if (file.filename !== `${expected.version}_${expected.name}.sql` || file.sha256 !== expected.sha256) {
      throw new Error('Unexpected production migration range or SQL')
    }
  }
  if (migration(files[attestations.baselineCount - 1].filename).version !== attestations.baselineVersion) {
    throw new Error('Unexpected production migration baseline')
  }

  const canonicalRows = history.map((row, index) => {
    const applied = attestedApprovedByVersion.get(row?.version)
    if (applied && (row.statementCount !== applied.statementCount ||
        row.statementsSha256 !== applied.statementsSha256)) {
      throw new Error(`Approved production migration attestation failed at row ${index + 1}`)
    }
    const alias = attestedAliases.get(row?.version)
    if (!alias) return row
    const file = files[index]
    if (row.name !== alias.deployedName || row.statementCount !== alias.statementCount ||
        row.statementsSha256 !== alias.statementsSha256 ||
        file?.filename !== `${alias.version}_${alias.repositoryName}.sql` ||
        file.sha256 !== alias.repositorySha256) {
      throw new Error(`Production migration attestation failed at row ${index + 1}`)
    }
    return { version: row.version, name: alias.repositoryName }
  })
  const plan = planReleaseMigrationsFromHistory(files.map(({ filename }) => filename), canonicalRows)
  if (snapshot.oldHelperCount !== 0 || snapshot.oldHelperReferenceCount !== 0 ||
      snapshot.functions.length !== attestations.convergence.length) {
    throw new Error('Production helper convergence is incomplete')
  }
  if (attestedRedefinitionsValidated) throw new Error(attestedRedefinitionsValidated)
  const appliedVersions = new Set(canonicalRows.map(({ version }) => version))
  for (const [index, { key, fields }] of convergenceEntries.entries()) {
    const actual = snapshot.functions[index]
    const list = redefinitionsByHelper.get(key)
    let overriddenBody = null
    if (list) {
      for (const redefinition of list) {
        if (appliedVersions.has(redefinition.version)) overriddenBody = redefinition.bodySha256
      }
    }
    for (const [field, expectedJson] of fields) {
      const actualValue = actual?.[field]
      if (field === 'bodySha256' && overriddenBody !== null) {
        if (actualValue !== overriddenBody) {
          throw new Error(`Production helper convergence failed at function ${index + 1}`)
        }
      } else if (typeof actualValue === 'string' && expectedJson[0] === '"') {
        if (JSON.stringify(actualValue) !== expectedJson) {
          throw new Error(`Production helper convergence failed at function ${index + 1}`)
        }
      } else if (JSON.stringify(actualValue) !== expectedJson) {
        throw new Error(`Production helper convergence failed at function ${index + 1}`)
      }
    }
  }
  return {
    ...plan,
    deployedHistory: history.map(({ version, name }) => ({ version, name })),
    attestedAliases: attestedAliasSummary.map((entry) => ({ ...entry })),
    projectRef,
  }
}

export const readProductionHistorySnapshot = (payload) => {
  const rows = Array.isArray(payload) ? payload : payload?.rows
  if (!Array.isArray(rows) || rows.length !== 1 || !rows[0]?.snapshot) {
    throw new Error('Production history query must return one attestation snapshot')
  }
  return rows[0].snapshot
}

export const validateAppliedMigrationDelta = ({ beforeVersions, afterVersions, expectedVersions }) => {
  const appliedVersions = afterVersions.filter((version) => !beforeVersions.includes(version))
  const failures = []
  if (JSON.stringify(appliedVersions) !== JSON.stringify(expectedVersions)) {
    failures.push(`applied migration delta ${appliedVersions.join(',') || '<empty>'} did not match expected ${expectedVersions.join(',') || '<empty>'}`)
  }
  const expectedAfter = [...beforeVersions, ...expectedVersions]
  if (JSON.stringify(afterVersions) !== JSON.stringify(expectedAfter)) {
    failures.push('post-migration schema history was not the exact ordered deployed-to-HEAD history')
  }
  return { appliedVersions, failures }
}

if (isMainModule(import.meta.url)) {
  if (process.argv[2] === '--history-file') {
    const payload = JSON.parse(readFileSync(process.argv[3], 'utf8'))
    if (process.argv[4] !== '--project-ref') throw new Error('Production project ref is required')
    const args = process.argv.slice(6)
    const comparePlan = args[0] === '--expected-plan-sha256'
    const expectedDigest = comparePlan ? args.splice(0, 2)[1] : undefined
    if (comparePlan && !/^[a-f0-9]{64}$/.test(expectedDigest ?? '')) {
      throw new Error('Expected soaked migration plan SHA-256 is required')
    }
    const files = args.map((filename) => {
      if (path.basename(filename) !== filename) throw new Error('Migration filename must not contain a path')
      return {
        filename,
        sha256: createHash('sha256').update(readFileSync(path.join('supabase/migrations', filename))).digest('hex'),
      }
    })
    const plan = JSON.stringify(planAttestedProductionMigrations(
      files, readProductionHistorySnapshot(payload), process.argv[5],
    ))
    if (comparePlan && createHash('sha256').update(plan).digest('hex') !== expectedDigest) {
      throw new Error('Production migration plan changed since the successful soak')
    }
    process.stdout.write(plan)
  } else {
    process.stdout.write(JSON.stringify(planReleaseMigrations(process.argv.slice(3), process.argv[2] ?? '')))
  }
}
