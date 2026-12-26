/**
 * Supabase's replaceable API keys, falling back to the legacy ones until those are
 * switched off. The runtime provides the new keys as JSON, keyed by name.
 */
const pick = (env, dictionary, legacy) => {
  try { return JSON.parse(env(dictionary) || '{}').default || env(legacy); } catch { return env(legacy); }
};
export const secretKey = (env) => pick(env, 'SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY');
export const publishableKey = (env) => pick(env, 'SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY');

/** New keys (sb_...) are not JWTs, so they must not be sent as a bearer token. */
export const keyHeaders = (key) => ({ apikey: key, ...(key.startsWith('sb_') ? {} : { Authorization: `Bearer ${key}` }) });
