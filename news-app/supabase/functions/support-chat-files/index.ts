import { createClient } from 'npm:@supabase/supabase-js@2.108.2'
import { createSupportFilesHandler } from './handler.mjs'
import { publishableKey, secretKey } from '../_shared/supabase-keys.mjs'
const env = (name: string) => Deno.env.get(name)
const url = env('SUPABASE_URL')!
const key = publishableKey(env)!
const admin = createClient(url, secretKey(env)!, { auth: { persistSession: false, autoRefreshToken: false } })
const handler = createSupportFilesHandler({
 admin,
 userClient: (request: Request) => createClient(url,key,{ auth:{persistSession:false,autoRefreshToken:false},global:{headers:{Authorization:request.headers.get('authorization') || `Bearer ${key}`}} }),
})
// The handler authorizes each request using the visitor capability or the
// verified account JWT through checked RPCs; cleanup uses a Vault secret.
Deno.serve(handler)
