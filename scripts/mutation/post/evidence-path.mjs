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

const contains = (root, target) => {
  const relative = path.relative(root, target)
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

export function externalEvidencePath(evidence, repository, admittedRoot) {
  const target = realPathOfNearestAncestor(path.resolve(evidence))
  const root = realPathOfNearestAncestor(path.resolve(repository))
  if (target === root || contains(root, target)) {
    throw new Error('Generated evidence must stay outside the repository')
  }
  if (admittedRoot != null) {
    const admitted = realPathOfNearestAncestor(path.resolve(admittedRoot))
    if (!contains(admitted, target)) {
      throw new Error('Generated evidence must stay inside the admitted lane root')
    }
  }
  return target
}
