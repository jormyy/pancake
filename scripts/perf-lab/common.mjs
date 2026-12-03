import { labTarget } from './target.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, realpath, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { captureFileLimit } from './bounded-log.mjs'

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const target = labTarget()
export const labRoot = path.join(homedir(), target.relativeRoot)
export const project = target.project
export const digest = value => createHash('sha256').update(value).digest('hex')

export async function requireMini() {
  assert.equal(process.env.PERF_LAB_ON_MINI, '1', 'Run this command through perf:lab on the mini')
  assert.equal(await realpath(sourceRoot), path.join(labRoot, 'repo'), 'The lab must use its isolated mini checkout')
  assert.equal(process.versions.node.split('.')[0], '22', 'The lab requires Node 22')
}

export async function json(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const bytes = `${JSON.stringify(value, null, 2)}\n`
  assert.ok(Buffer.byteLength(bytes) <= captureFileLimit, `Capture file limit exceeded: ${path.basename(file)}`)
  await writeFile(`${file}.tmp`, bytes, { mode: 0o600 })
  await rename(`${file}.tmp`, file)
}

export function publicUrl(value) {
  const url = new URL(value)
  for (const key of [...url.searchParams.keys()]) url.searchParams.set(key, '[redacted]')
  url.username = ''
  url.password = ''
  return url.href
}

export function safeHeaders(headers) {
  const allowed = new Set(['cache-control', 'content-type', 'content-length', 'content-encoding', 'etag', 'last-modified', 'vary', 'age', 'x-cache'])
  return Object.fromEntries(Object.entries(headers).filter(([key]) => allowed.has(key.toLowerCase())))
}
