// Public, read-only. Only the files listed here can be downloaded.
export const FILES = new Set([
  'docs/capability_statement.pdf',
  // News archive, Vietnamese site
  'files/photos.zip',
  'news/articles/article_1/video_1.mp4',
  'news/articles/article_3/video_1.mp4',
  'news/articles/article_3/video_2.mp4',
  'news/articles/article_3/video_3.mp4',
  // The same addresses on the English site hold different files.
  'en/files/photos.zip',
  'en/news/articles/article_1/video_1.mp4',
  'en/news/articles/article_3/video_1.mp4',
  'en/news/articles/article_3/video_2.mp4',
  'en/news/articles/article_3/video_3.mp4',
  // English home page videos and music
  'en/bgVideos/blueflow.mp4',
  'en/bgVideos/home_bg_1.mp4',
  'en/bgVideos/home_bg_1_mobile.mp4',
  'en/bgVideos/home_bg_2.mp4',
  'en/bgVideos/home_bg_2_mobile.mp4',
  'en/bgVideos/home_bg_3.mp4',
  'en/bgVideos/home_bg_3_mobile.mp4',
  'en/bgVideos/home_bg_4.mp4',
  'en/bgVideos/home_bg_4_mobile.mp4',
  'en/bgVideos/video-text-fifa2026.mp4',
  'en/bgVideos/video-text-football.mp4',
  'en/music/mixkit-a-very-happy-christmas-897.mp3',
  // Newsroom videos, named after their Supabase originals
  'newsroom/b4c91dc6-4d85-40fc-b44b-c700bad8ef17.mp4',
  'newsroom/4120dae4-9ee3-4045-93db-f6c0427a7ae3.mp4',
  'newsroom/0856fc8b-b472-40d2-83ff-57957fbccbba.mp4',
  'newsroom/7d4fb846-ab11-4eee-836c-ef4dce79f07f.mp4',
  // gizen.longd.tech and gizvn.longd.tech
  'giz/en/GIZ-ICUE_Video.mp4',
  'giz/en/bg_video.mp4',
  'giz/vn/GIZ-ICUE_Video.mp4',
  'giz/vn/bg_video.mp4',
  // PDF export fonts for hr.icue.vn
  'fonts/NotoSansCJKjp-Regular.ttf',
  'fonts/NotoSansCJKkr-Regular.ttf',
  'fonts/NotoSansCJKsc-Regular.ttf',
])
const TYPES = { pdf: 'application/pdf', mp4: 'video/mp4', mp3: 'audio/mpeg', zip: 'application/zip', ttf: 'font/ttf' }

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
    headers.set('Content-Type', TYPES[key.split('.').pop()])
    headers.set('ETag', object.httpEtag)
    headers.set('Accept-Ranges', 'bytes')
    // Newsroom names are never reused. Other files get one day, so a replaced
    // document reaches returning visitors soon.
    headers.set('Cache-Control', key.startsWith('newsroom/') ? 'public, max-age=31536000, immutable' : 'public, max-age=86400')
    headers.set('X-Content-Type-Options', 'nosniff')
    // The HR app reads its fonts from script, which needs permission across sites.
    if (key.startsWith('fonts/')) headers.set('Access-Control-Allow-Origin', '*')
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
