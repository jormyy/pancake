import process from 'node:process'
import { pathToFileURL } from 'node:url'

/** @param {string} moduleUrl */
export function isMainModule(moduleUrl) {
  const entry = process.argv[1]
  return entry ? moduleUrl === pathToFileURL(entry).href : false
}
