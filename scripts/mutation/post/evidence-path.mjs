import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'

const realPathOfNearestAncestor = (target) => {
  const parts = []
  let current = target
  while (!existsSync(current)) {
    const parent = path.dirname(current)
    if (parent === current) break
    parts.unshift(path.basename(current))
    current = parent
  }
  return path.join(realpathSync(current), ...parts)
}

export function externalEvidencePath(evidence, repository) {
  const target = realPathOfNearestAncestor(path.resolve(evidence))
  const root = realPathOfNearestAncestor(path.resolve(repository))
  const relative = path.relative(root, target)
  if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
    throw new Error('Generated evidence must stay outside the repository')
  }
  return target
}
