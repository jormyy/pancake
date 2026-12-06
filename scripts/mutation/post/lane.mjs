import assert from 'node:assert/strict'
import { basename, dirname, resolve } from 'node:path'
import { homedir } from 'node:os'

export const lane = dirname(process.cwd())
assert.equal(dirname(lane), resolve(homedir(), 'pancake-t_4ba51e0d/lanes'))
assert.ok(['post', 'claude-post'].includes(basename(lane)), `Unexpected post lane root ${lane}`)
assert.equal(process.cwd(), resolve(lane, 'repo'))
