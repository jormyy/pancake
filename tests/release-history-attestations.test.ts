import { attestedMigrationFiles, convergenceAfter } from './helpers/attested-migrations'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import {
  planAttestedProductionMigrations,
  readProductionHistorySnapshot,
} from './e2e/release-soak-migration-plan.mjs'

const attestation = JSON.parse(readFileSync('tests/e2e/release-history-attestations.json', 'utf8'))
const aliasVersions: string[] = attestation.aliases.map((alias: { version: string }) => alias.version)
const aliasesByVersion = new Map<string, { version: string; deployedName: string; statementCount: number; statementsSha256: string }>(
  attestation.aliases.map((entry: { version: string; deployedName: string; statementCount: number; statementsSha256: string }) => [entry.version, entry]),
)
const approvedByVersion = new Map<string, { version: string; statementCount: number; statementsSha256: string }>(
  attestation.approvedMigrations.map((entry: { version: string; statementCount: number; statementsSha256: string }) => [entry.version, entry]),
)
const files = attestedMigrationFiles
type HistoryFixtureRow = {
  version: string
  name: string
  statementCount: number
  statementsSha256: string
}
const allHistoryRows: HistoryFixtureRow[] = files.map(({ filename }) => {
  const version = filename.split('_')[0]
  const name = filename.slice(version.length + 1, -4)
  const alias = aliasesByVersion.get(version)
  const fingerprint = alias ?? approvedByVersion.get(version)
  return {
    version,
    name: alias?.deployedName ?? name,
    statementCount: fingerprint?.statementCount ?? 0,
    statementsSha256: fingerprint?.statementsSha256 ?? '',
  }
})
const allVersions = allHistoryRows.map((row) => row.version)
const fixture = (applied = 0) => {
  const count = attestation.baselineCount + applied
  return {
    history: allHistoryRows.slice(0, count).map((row) => ({ ...row })),
    functions: convergenceAfter(allVersions.slice(0, count)),
    oldHelperCount: 0,
    oldHelperReferenceCount: 0,
  }
}
const redefinitionCases: [string, string][] = attestation.convergenceRedefinitions
  .map((row: { version: string, name: string }) => [row.version, row.name])
const approvedIndex = (version: string) => attestation.approvedMigrations.findIndex((row: { version: string }) => row.version === version)
const helperIndex = (row: { name: string, identityArguments: string }) => attestation.convergence.findIndex(
  (helper: { name: string, identityArguments: string }) => helper.name === row.name && helper.identityArguments === row.identityArguments)

describe('attested production migration history', () => {
  it.each([...Array(attestation.approvedMigrations.length + 1).keys()])('plans only the approved suffix after %i applied migrations', (applied) => {
    const snapshot = fixture(applied)
    const before = structuredClone(snapshot)
    const result = planAttestedProductionMigrations(files, snapshot, attestation.projectRef)
    expect(result.pendingFiles).toEqual(files.slice(attestation.baselineCount + applied).map((file) => file.filename))
    expect(result.attestedAliases).toHaveLength(24)
    expect(result.attestedAliases.filter((alias: { difference: string }) => alias.difference === 'label-only')).toHaveLength(21)
    expect(result.attestedAliases.filter((alias: { difference: string }) => alias.difference === 'temporary-helper-identifiers'))
      .toEqual(['20260627000011', '20260627000017', '20260627000025'].map((version) => ({
        version, difference: 'temporary-helper-identifiers',
      })))
    expect(snapshot).toEqual(before)
    expect(result.deployedHistory).toEqual(before.history.map(({ version, name }) => ({ version, name })))
  })

  it.each(aliasVersions)(
    'rejects changed stored SQL for audited migration %s', (version) => {
      const snapshot = fixture()
      const row = snapshot.history.find((entry) => entry.version === version)!
      row.statementsSha256 = '0'.repeat(64)
      expect(() => planAttestedProductionMigrations(files, snapshot, attestation.projectRef)).toThrow('attestation failed')
    },
  )

  it('rejects an unaudited baseline even when repository and history agree', () => {
    const changed = structuredClone(files)
    const snapshot = fixture()
    const index = attestation.baselineCount - 1
    changed[index].filename = changed[index].filename.replace(attestation.baselineVersion, '20260828000003')
    snapshot.history[index].version = '20260828000003'
    expect(() => planAttestedProductionMigrations(changed, snapshot, attestation.projectRef))
      .toThrow('Unexpected production migration baseline')
  })

  it.each([...attestation.approvedMigrations.keys()])('rejects altered or absent stored SQL for approved migration %i', (index) => {
    for (const [field, values] of [
      ['statementCount', [undefined, -1]],
      ['statementsSha256', [undefined, '0'.repeat(64)]],
    ] as const) {
      for (const value of values) {
        const snapshot = fixture(index + 1)
        const target = snapshot.history[attestation.baselineCount + index] as Record<string, unknown>
        target[field] = value
        expect(() => planAttestedProductionMigrations(files, snapshot, attestation.projectRef))
          .toThrow(`Approved production migration attestation failed at row ${attestation.baselineCount + index + 1}`)
      }
    }
  })

  it.each(['', 'anotherproject', undefined])('rejects an unbound target %s', (projectRef) => {
    expect(() => planAttestedProductionMigrations(files, fixture(), projectRef)).toThrow('Unattested production project')
  })

  it('rejects a missing snapshot or function collection', () => {
    for (const snapshot of [undefined, { history: fixture().history }]) {
      expect(() => planAttestedProductionMigrations(files, snapshot, attestation.projectRef)).toThrow('attestation is missing')
    }
  })

  it('rejects unknown names, even when their SQL hash matches an audited row', () => {
    const snapshot = fixture()
    const row = snapshot.history.find((entry) => entry.version === attestation.aliases[0].version)!
    row.name = 'unknown_alias'
    expect(() => planAttestedProductionMigrations(files, snapshot, attestation.projectRef)).toThrow('attestation failed')
    row.name = attestation.aliases[0].repositoryName
    expect(() => planAttestedProductionMigrations(files, snapshot, attestation.projectRef)).toThrow('attestation failed')
    const other = fixture()
    other.history[0].name = 'unknown_alias'
    expect(() => planAttestedProductionMigrations(files, other, attestation.projectRef)).toThrow('diverges at row 1')
  })

  it('rejects missing SQL fingerprints and changed statement counts', () => {
    for (const field of ['statementCount', 'statementsSha256'] as const) {
      const snapshot = fixture()
      const row = snapshot.history.find((entry) => entry.version === attestation.aliases[0].version)! as Record<string, unknown>
      row[field] = undefined
      expect(() => planAttestedProductionMigrations(files, snapshot, attestation.projectRef)).toThrow('attestation failed')
    }
    const snapshot = fixture()
    snapshot.history.find((entry) => entry.version === attestation.aliases[0].version)!.statementCount++
    expect(() => planAttestedProductionMigrations(files, snapshot, attestation.projectRef)).toThrow('attestation failed')
  })

  it('rejects changed historical repository SQL', () => {
    const changed = structuredClone(files)
    changed.find((file) => file.filename.startsWith(attestation.aliases[0].version))!.sha256 = 'f'.repeat(64)
    expect(() => planAttestedProductionMigrations(changed, fixture(), attestation.projectRef)).toThrow('attestation failed')
  })

  it('rejects missing, duplicate, reordered and foreign deployed versions', () => {
    const missing = fixture()
    missing.history.splice(1, 1)
    const duplicate = fixture()
    duplicate.history[1] = { ...duplicate.history[0] }
    const reordered = fixture()
    ;[reordered.history[0], reordered.history[1]] = [reordered.history[1], reordered.history[0]]
    const foreign = fixture()
    foreign.history[1].version = '19000101000000'
    for (const [snapshot, message] of [
      [missing, 'Production history is outside the audited migration range'],
      [duplicate, `Production migration history contains duplicate version ${duplicate.history[0].version}`],
      [reordered, 'Production migration history diverges at row 1'],
      [foreign, 'Production migration history diverges at row 2'],
    ] as const) {
      expect(() => planAttestedProductionMigrations(files, snapshot, attestation.projectRef)).toThrow(message)
    }
  })

  it('rejects an extra pending migration and changed approved migration SQL', () => {
    const extra = [...files, { filename: '20260922000001_unreviewed.sql', sha256: 'a'.repeat(64) }]
    expect(() => planAttestedProductionMigrations(extra, fixture(), attestation.projectRef)).toThrow('audited migration range')
    const baseSnapshot = fixture()
    for (let index = attestation.baselineCount; index < files.length; index++) {
      const changed = files.slice()
      changed[index] = { ...files[index], sha256: 'f'.repeat(64) }
      expect(() => planAttestedProductionMigrations(changed, baseSnapshot, attestation.projectRef)).toThrow('Unexpected production migration range or SQL')
    }
  }, 30_000)

  it('rejects deployed history longer than the repository through the strict planner', () => {
    const snapshot = fixture(attestation.approvedMigrations.length)
    snapshot.history.push({ version: '29990101000001', name: 'foreign', statementCount: 0, statementsSha256: '' })
    expect(() => planAttestedProductionMigrations(files, snapshot, attestation.projectRef))
      .toThrow('Production migration history contains versions not present in the repository')
  })

  it('rejects changed helper bodies, signatures, settings and effective grants', () => {
    for (const field of Object.keys(attestation.convergence[0])) {
      const snapshot = fixture()
      snapshot.functions[0][field] = null
      expect(() => planAttestedProductionMigrations(files, snapshot, attestation.projectRef)).toThrow('convergence failed')
    }
    for (let index = 0; index < attestation.convergence.length; index++) {
      const snapshot = fixture()
      snapshot.functions[index].bodySha256 = 'f'.repeat(64)
      expect(() => planAttestedProductionMigrations(files, snapshot, attestation.projectRef)).toThrow('convergence failed')
    }
  })

  it.each(redefinitionCases)(
    'expects the %s redefinition of %s only once that migration is applied', (version: string, name: string) => {
      const redefinition = attestation.convergenceRedefinitions.find((row: { version: string, name: string }) => row.version === version && row.name === name)
      const helper = helperIndex(redefinition)
      const applied = approvedIndex(version)
      expect(applied).toBeGreaterThanOrEqual(0)
      expect(helper).toBeGreaterThanOrEqual(0)
      const previousBody = fixture(applied).functions[helper].bodySha256
      expect(previousBody).not.toBe(redefinition.bodySha256)
      expect(fixture(applied + 1).functions[helper].bodySha256).toBe(redefinition.bodySha256)
      const early = fixture(applied)
      early.functions[helper].bodySha256 = redefinition.bodySha256
      expect(() => planAttestedProductionMigrations(files, early, attestation.projectRef)).toThrow(`convergence failed at function ${helper + 1}`)
      const stale = fixture(applied + 1)
      stale.functions[helper].bodySha256 = previousBody
      expect(() => planAttestedProductionMigrations(files, stale, attestation.projectRef)).toThrow(`convergence failed at function ${helper + 1}`)
    },
  )

  it('binds every helper redefinition to its approved migration SQL', () => {
    expect(attestation.convergenceRedefinitions.length).toBeGreaterThan(0)
    for (const row of attestation.convergenceRedefinitions) {
      const approved = attestation.approvedMigrations.find((entry: { version: string }) => entry.version === row.version)
      expect(approved, row.version).toBeTruthy()
      const sql = readFileSync(`supabase/migrations/${approved.version}_${approved.name}.sql`, 'utf8')
      expect(createHash('sha256').update(sql).digest('hex')).toBe(approved.sha256)
      const bodies = [...sql.matchAll(/\$(\w*)\$([\s\S]*?)\$\1\$/g)].map((match) => createHash('sha256').update(match[2]).digest('hex'))
      expect(bodies, `${row.version} ${row.name}`).toContain(row.bodySha256)
      expect(helperIndex(row)).toBeGreaterThanOrEqual(0)
    }
    const versions = attestation.convergenceRedefinitions.map((row: { version: string }) => row.version)
    expect(versions).toEqual([...versions].sort())
  })

  it('rejects absent convergence, old helper objects and stale helper calls', () => {
    const missing = fixture()
    missing.functions.pop()
    const oldName = { ...fixture(), oldHelperCount: 1 }
    const oldCall = { ...fixture(), oldHelperReferenceCount: 1 }
    const absent = { ...fixture(), oldHelperCount: undefined }
    for (const snapshot of [missing, oldName, oldCall, absent]) {
      expect(() => planAttestedProductionMigrations(files, snapshot, attestation.projectRef)).toThrow('convergence is incomplete')
    }
  })

  it('accepts both CLI envelopes but rejects legacy, empty and ambiguous snapshots', () => {
    const snapshot = fixture()
    expect(readProductionHistorySnapshot([{ snapshot }])).toEqual(snapshot)
    expect(readProductionHistorySnapshot({ rows: [{ snapshot }] })).toEqual(snapshot)
    for (const payload of [null, {}, [], { rows: [] }, { rows: fixture().history }, [{ snapshot }, { snapshot }]]) {
      expect(() => readProductionHistorySnapshot(payload)).toThrow('one attestation snapshot')
    }
  })

})
