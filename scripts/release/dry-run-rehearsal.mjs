import { readFile } from 'node:fs/promises'
import path from 'node:path'

export function dryRunStatePath(candidate, root, stateFile) {
  const directory = stateFile ? path.dirname(stateFile) : ''
  return path.basename(directory) === 'live'
    ? path.join(path.dirname(directory), 'dry-run', 'state.json')
    : path.join(root, 'evidence/releases', candidate, 'dry-run', 'state.json')
}

export async function requireDryRunRehearsal({ dryRun = false, rollback = false, root = undefined, candidate = undefined, stateFile = undefined } = {}) {
  if (dryRun || rollback) return null
  const file = dryRunStatePath(candidate, root, stateFile)
  let state
  try {
    state = JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    throw new Error('Run the dry run first')
  }
  if (state.candidate !== candidate || !state.completed?.receipt) throw new Error('Run the dry run first: this candidate has no completed dry-run receipt')
  return file
}
