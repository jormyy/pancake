import assert from 'node:assert/strict'
import test from 'node:test'
import { assertSameApiIssuer, exportApiIssuer } from './retain-release-assets-guard.mjs'

const html = origin => `<link rel="preconnect" href="${origin}" crossOrigin="anonymous" />`

test('reads the API issuer from the boot shell preconnect', () => {
  assert.equal(exportApiIssuer(html('https://one.supabase.co')), 'https://one.supabase.co')
  assert.equal(exportApiIssuer('<html></html>'), null)
})

test('refuses a predecessor export built against a different API issuer', () => {
  assert.doesNotThrow(() => assertSameApiIssuer(html('https://one.supabase.co'), html('https://one.supabase.co'), 'https://one.supabase.co'))
  assert.throws(() => assertSameApiIssuer(html('https://old.supabase.co'), html('https://new.supabase.co'), 'https://new.supabase.co'), /different API issuer/)
  assert.throws(() => assertSameApiIssuer(html('https://old.supabase.co'), null, 'https://new.supabase.co'), /different API issuer/)
})
