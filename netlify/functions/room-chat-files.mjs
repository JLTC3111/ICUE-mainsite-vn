import { createClient } from '@supabase/supabase-js'
import { createRoomFilesHandler } from '../../news-app/supabase/functions/room-chat-files/handler.mjs'
import { prepareRoomImage, prepareRoomVoice, sanitizeRoomMedia } from './lib/room-media.mjs'

let handler
export default async function roomFiles(request) {
  if (!handler) {
    const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
    const key = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY
    const service = process.env.SUPABASE_SERVICE_ROLE_KEY
    if (!url || !key || !service) return Response.json({ error: 'File service unavailable.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
    const auth = { persistSession: false, autoRefreshToken: false }
    handler = createRoomFilesHandler({
      admin: createClient(url, service, { auth, global: { fetch: (resource, init) => fetch(resource, {
        ...init, signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(init?.signal ? [init.signal] : [])]),
      }) } }),
      userClient: req => createClient(url, key, { auth, global: { headers: { Authorization: req.headers.get('authorization') || '' } } }),
      sanitizeImage: sanitizeRoomMedia,
      sanitizeVideo: sanitizeRoomMedia,
      prepareImage: prepareRoomImage,
      prepareVoice: prepareRoomVoice,
    })
  }
  return handler(request)
}
