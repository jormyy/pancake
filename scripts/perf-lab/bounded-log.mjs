import assert from 'node:assert/strict'
import process from 'node:process'
import { Buffer } from 'node:buffer'
import { appendFileSync as append, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { appendFile as appendAsync } from 'node:fs/promises'

export const captureFileLimit = 1024 * 1024 * 1024

function createBoundedAppender(maximum = captureFileLimit) {
  assert.ok(Number.isSafeInteger(maximum) && maximum > 0)
  const sizes = new Map()
  const write = (file, data, options) => {
    let size = sizes.get(file)
    if (size === undefined) {
      try { size = statSync(file).size }
      catch (error) { if (error.code !== 'ENOENT') throw error; size = 0 }
    }
    const next = size + Buffer.byteLength(data)
    assert.ok(next <= maximum, `Capture file limit exceeded: ${path.basename(file)} (${maximum} bytes)`)
    append(file, data, options)
    sizes.set(file, next)
  }
  write.reset = () => sizes.clear()
  return write
}

const bounded = createBoundedAppender()
const dropped = new Map()
export function appendFileSync(file, data, options) {
  if (process.env.PERF_LAB_ON_MINI !== '1') { append(file, data, options); return }
  try { bounded(file, data, options) }
  catch (error) {
    if (!error.message.startsWith('Capture file limit exceeded:')) throw error
    const status = dropped.get(file) ?? { critical: true, limited: true, maximum: captureFileLimit, discardedBytes: 0, droppedWrites: 0 }
    status.discardedBytes += Buffer.byteLength(data)
    status.droppedWrites++
    dropped.set(file, status)
    appendMetadata(file, status)
  }
}
export async function appendFile(file, data, options) {
  if (process.env.PERF_LAB_ON_MINI === '1') appendFileSync(file, data, options)
  else await appendAsync(file, data, options)
}

function appendMetadata(file, status) {
  writeFileSync(`${file}.limit.json`, `${JSON.stringify(status)}\n`, { mode: 0o600 })
}

export function captureProcessOutput(child, file, maximum = 64 * 1024 * 1024) {
  const append = createBoundedAppender(maximum)
  let discardedBytes = 0, limited = false, error
  const write = bytes => {
    if (limited || error) { discardedBytes += bytes.length; return }
    try { append(file, bytes, { mode: 0o600 }) }
    catch (value) {
      discardedBytes += bytes.length
      if (value.message.startsWith('Capture file limit exceeded:')) limited = true
      else error = value
    }
  }
  child.stdout.on('data', write)
  child.stderr.on('data', write)
  return {
    close() {
      child.stdout.off('data', write)
      child.stderr.off('data', write)
      const status = { maximum, limited, discardedBytes }
      appendMetadata(file, status)
      if (error) throw error
      return status
    },
  }
}
