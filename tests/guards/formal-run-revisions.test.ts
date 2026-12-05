import { expect, it } from 'vitest'
import { unreachableRuns } from '../../tools/formal/work-queue/reachability.mjs'

const runs = [
    { name: 'reachable', rev: 'aaa' },
    { name: 'unreachable', rev: 'bbb' },
    { name: 'missing', rev: 'ccc' },
    { name: 'current' },
]

it('fails a run when its revision is missing or unreachable from main', () => {
    expect(unreachableRuns(runs, {
        originMainPresent: true,
        commitExists: (rev: string) => rev !== 'ccc',
        isAncestor: (rev: string) => rev === 'aaa',
    })).toEqual([
        { name: 'unreachable', reason: 'bbb is not reachable from origin/main; CI clones only branches and tags.' },
        { name: 'missing', reason: 'this clone lacks ccc. Fetch full history with git fetch --unshallow.' },
    ])
})

it('skips the main reachability rule when origin/main is absent', () => {
    expect(unreachableRuns(runs, {
        originMainPresent: false,
        commitExists: () => true,
        isAncestor: () => false,
    })).toEqual([])
})
