import { parentPort, workerData } from 'node:worker_threads'
import { apply, createWorld, enabled, fingerprint } from './model.mjs'

const { repo, initial, paths } = workerData
const replay = async steps => {
    const world = await createWorld(repo, initial)
    for (const step of steps) await apply(world, step)
    return world
}
const children = []
for (const steps of paths) {
    const base = await replay(steps)
    const ops = enabled(base)
    for (let index = 0; index < ops.length; index++) {
        const op = ops[index]
        const world = index === 0 ? base : await replay(steps)
        const violation = await apply(world, op)
        children.push({ steps: [...steps, op], key: violation ? null : fingerprint(world), violation })
        if (violation) break
    }
}
parentPort.postMessage(children)
