export function exportApiIssuer(html) {
  if (!html) return null
  const source = Buffer.isBuffer(html) ? html.toString('utf8') : String(html)
  for (const [tag] of source.matchAll(/<link[^>]*rel="preconnect"[^>]*>/g)) {
    const href = /href="([^"]+)"/.exec(tag)?.[1]
    if (href) return new URL(href).origin
  }
  return null
}

export function assertSameApiIssuer(previousHtml, currentHtml, configuredUrl) {
  const previous = exportApiIssuer(previousHtml)
  if (!previous) return
  const current = exportApiIssuer(currentHtml) ?? (configuredUrl ? new URL(configuredUrl).origin : null)
  if (!current) return
  if (previous !== current) {
    throw new Error(`Predecessor API issuer ${previous} is a different API issuer from this build's ${current}; changing the predecessor needs a clean export`)
  }
}
