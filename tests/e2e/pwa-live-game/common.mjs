import assert from 'node:assert/strict'
import path from 'node:path'

const project = 'pt4bafablec1'
const labRoot = path.resolve(process.env.PWA_LAB_ROOT ?? '/tmp/fable-c1')
assert.ok(labRoot === '/tmp/fable-c1' || labRoot.startsWith(`${process.cwd()}/tests/artifacts/`))
assert.equal(process.versions.node.split('.')[0], '22')
process.env.PERF_LAB_PROJECT = project
process.env.PERF_LAB_PORT_PREFIX = '649'
process.env.PERF_LAB_LANE = 'fable-c1'
process.env.DOCKER_CONTEXT = 'desktop-linux'
delete process.env.DOCKER_HOST
