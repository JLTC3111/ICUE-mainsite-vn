// Public, read-only. Only the files listed here can be downloaded.
const FILES = new Set(['docs/capability_statement.pdf'])

export default {
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } })
    }
    const key = new URL(request.url).pathname.slice(1)
    if (!FILES.has(key)) return new Response('Not found', { status: 404 })

    const object = request.method === 'HEAD'
      ? await env.FILES.head(key)
      : await env.FILES.get(key, { range: request.headers, onlyIf: request.headers })
    if (!object) return new Response('Not found', { status: 404 })

    const headers = new Headers()
    object.writeHttpMetadata(headers)
    headers.set('Content-Type', 'application/pdf')
    headers.set('ETag', object.httpEtag)
    headers.set('Accept-Ranges', 'bytes')
    // One day, so a replaced document reaches returning visitors soon.
    headers.set('Cache-Control', 'public, max-age=86400')
    headers.set('X-Content-Type-Options', 'nosniff')
    // Lets the site keep its translated "Save as" names.
    const name = new URL(request.url).searchParams.get('name') || ''
    if (/^[\w-]{1,80}\.pdf$/.test(name)) headers.set('Content-Disposition', `attachment; filename="${name}"`)

    if (request.method === 'HEAD') {
      headers.set('Content-Length', String(object.size))
      return new Response(null, { headers })
    }
    // R2 returns no body when the visitor's cached copy is still current.
    if (!object.body) return new Response(null, { status: request.headers.has('If-None-Match') || request.headers.has('If-Modified-Since') ? 304 : 412, headers })
    if (request.headers.has('Range') && object.range) {
      const offset = object.range.offset ?? object.size - object.range.suffix
      const length = object.range.length ?? object.size - offset
      headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${object.size}`)
      headers.set('Content-Length', String(length))
      return new Response(object.body, { status: 206, headers })
    }
    headers.set('Content-Length', String(object.size))
    return new Response(object.body, { headers })
  },
}
