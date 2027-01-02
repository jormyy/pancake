import { createRequire } from 'node:module'
import { maskSqlNonCode } from '../check-db-function-sources.mjs'

const catalog = createRequire(import.meta.url)('../../supabase/sql/function-catalog.json')

export default function functionAccess({ definitions, functions = catalog.functions }) {
  const failures = []
  for (const [key, definition] of definitions) {
    const header = maskSqlNonCode(definition)
    if (/\bSECURITY\s+DEFINER\b/i.test(header) && !/\bSET\s+"?search_path"?\s*(?:=|TO\b)/i.test(header)) {
      failures.push(`${key}: SECURITY DEFINER must pin search_path`)
    }
  }
  // Catalog parity alone would accept an accidental default grant if the manifest was refreshed with it.
  for (const [key, { acl }] of Object.entries(functions)) {
    if (key.startsWith('public.') && acl.some(grant => /^(?:PUBLIC|anon)\|EXECUTE\|/.test(grant))) {
      failures.push(`${key}: anonymous execution of a public RPC`)
    }
  }
  return failures
}
