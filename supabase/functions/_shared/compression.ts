const ZERO_Q_RE = /^\s*q\s*=\s*0(?:\.0*)?\s*$/
const ACCEPT_ENCODING_RE = /(?:^|,)\s*accept-encoding\s*(?:,|$)/i

function acceptsGzip(header: string | null): boolean {
  if (!header) return false
  const lower = header.toLowerCase()
  const idx = lower.indexOf('gzip')
  if (idx === -1) return false
  if (lower.indexOf(';') === -1 && (lower === 'gzip' || lower.includes('gzip'))) {
    const parts = lower.split(',')
    for (let i = 0; i < parts.length; i++) if (parts[i].trim() === 'gzip') return true
    return false
  }
  const parts = lower.split(',')
  for (let i = 0; i < parts.length; i++) {
    const [name, ...params] = parts[i].trim().split(';')
    if (name === 'gzip' && !params.some(param => ZERO_Q_RE.test(param))) return true
  }
  return false
}

export async function compressApiResponse(request: Request, response: Response): Promise<Response> {
  const existingVary = response.headers.get('vary')
  const hasVary = existingVary !== null && ACCEPT_ENCODING_RE.test(existingVary)
  const canCompress = response.body !== null
    && !response.headers.has('content-encoding')
    && (response.headers.get('content-type')?.includes('application/json') ?? false)
    && acceptsGzip(request.headers.get('accept-encoding'))

  if (!canCompress) {
    if (hasVary) return response
    const headers = new Headers(response.headers)
    headers.set('vary', existingVary ? `${existingVary}, Accept-Encoding` : 'Accept-Encoding')
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  }

  const body = await response.arrayBuffer()
  const headers = new Headers(response.headers)
  if (!hasVary) headers.set('vary', existingVary ? `${existingVary}, Accept-Encoding` : 'Accept-Encoding')
  if (body.byteLength < 1024) return new Response(body, { status: response.status, statusText: response.statusText, headers })
  const compressed = await new Response(new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
  headers.set('content-encoding', 'gzip')
  headers.set('content-length', String(compressed.byteLength))
  return new Response(compressed, { status: response.status, statusText: response.statusText, headers })
}
