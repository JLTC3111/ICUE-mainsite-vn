import { createClient } from 'npm:@supabase/supabase-js@2.108.2'
import * as magick from 'npm:@imagemagick/magick-wasm@0.0.46'
import { createRoomFilesHandler } from './handler.mjs'
import { createMagickImageSanitizer } from './imageSanitizer.mjs'
import { publishableKey, secretKey } from '../_shared/supabase-keys.mjs'

await magick.initializeImageMagick(await Deno.readFile(new URL(import.meta.resolve('npm:@imagemagick/magick-wasm@0.0.46/magick.wasm'))))
const env = (name: string) => Deno.env.get(name)
const url = env('SUPABASE_URL')!
const key = publishableKey(env)!
const admin = createClient(url, secretKey(env)!, {
 auth: { persistSession: false, autoRefreshToken: false },
 global: { fetch: (resource, init) => fetch(resource, {
  ...init, signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(init?.signal ? [init.signal] : [])]),
 }) },
})
Deno.serve(createRoomFilesHandler({
 admin,
 userClient: (request: Request) => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: request.headers.get('authorization') || '' } } }),
 sanitizeImage: createMagickImageSanitizer(magick),
 // Edge has no full video transcoder. MP4 fails closed here. The same handler's
 // native server adapter injects a full FFmpeg decode/reencode implementation.
}))
