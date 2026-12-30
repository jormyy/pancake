import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'

const attestation = JSON.parse(readFileSync('tests/e2e/release-history-attestations.json', 'utf8'))
export const attestedMigrationFiles = readdirSync('supabase/migrations')
  .filter((filename) => filename.endsWith('.sql'))
  .sort()
  .map((filename) => ({
    filename,
    sha256: createHash('sha256').update(readFileSync(path.join('supabase/migrations', filename))).digest('hex'),
  }))

type ConvergedHelper = { name: string, identityArguments: string, bodySha256: string } & Record<string, unknown>
type Redefinition = ConvergedHelper & { version: string }

const redefinitionsByHelper = new Map<string, Redefinition[]>()
for (const row of (attestation.convergenceRedefinitions ?? []) as Redefinition[]) {
  const key = `${row.name}\0${row.identityArguments}`
  const list = redefinitionsByHelper.get(key)
  if (list) list.push(row)
  else redefinitionsByHelper.set(key, [row])
}

export function convergenceAfter(appliedVersions: Iterable<string>): ConvergedHelper[] {
  const applied = new Set(appliedVersions)
  return (attestation.convergence as ConvergedHelper[]).map((helper) => {
    const list = redefinitionsByHelper.get(`${helper.name}\0${helper.identityArguments}`)
    let latestBody: string | undefined
    if (list) {
      for (const row of list) {
        if (applied.has(row.version)) latestBody = row.bodySha256
      }
    }
    return latestBody !== undefined ? { ...helper, bodySha256: latestBody } : { ...helper }
  })
}

export function copyAttestedMigrations(root: string): void {
  const target = path.join(root, 'supabase/migrations')
  mkdirSync(target, { recursive: true })
  for (const { filename } of attestedMigrationFiles) {
    copyFileSync(path.join('supabase/migrations', filename), path.join(target, filename))
  }
}
