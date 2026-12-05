export function unreachableRuns(runs, { originMainPresent, commitExists, isAncestor }) {
    const problems = []
    for (const run of runs) {
        if (!run.rev) continue
        if (!commitExists(run.rev)) {
            problems.push({ name: run.name, reason: `this clone lacks ${run.rev}. Fetch full history with git fetch --unshallow.` })
            continue
        }
        if (originMainPresent && !isAncestor(run.rev)) {
            problems.push({ name: run.name, reason: `${run.rev} is not reachable from origin/main; CI clones only branches and tags.` })
        }
    }
    return problems
}
