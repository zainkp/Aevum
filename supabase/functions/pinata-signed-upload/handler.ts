import { createClient } from '@supabase/supabase-js';
import { corsHeaders } from '@supabase/supabase-js/cors';
import {
  hasFields,
  parseSignedUpload,
  parseUploadRequest,
  UPLOAD_TTL_SECONDS,
} from '../_shared/uploadContract.mts';
import { createLocalLimit } from './rateLimit.ts';
import { hasInitializedEncryption, type VaultRow } from './vault.ts';

interface Settings {
  supabaseUrl?: string;
  publishableKeys?: string;
  anonKey?: string;
  pinataJwt?: string;
  allowedOrigins?: string;
  rateLimitMode?: string;
}

function publicKey(settings: Settings): string | undefined {
  if (!settings.publishableKeys) return settings.anonKey?.trim();
  try {
    const key = JSON.parse(settings.publishableKeys).default;
    return typeof key === 'string' ? key.trim() : undefined;
  } catch {
    return undefined;
  }
}

function isOrigin(value: string) {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && url.origin === value && !value.includes('*');
  } catch {
    return false;
  }
}

// Also cap chunked requests and bodies whose declared length is inaccurate.
async function readJson(message: Request | Response, limit: number): Promise<unknown> {
  if (Number(message.headers.get('content-length')) > limit) {
    await message.body?.cancel();
    throw new RangeError();
  }
  if (!message.body) throw new SyntaxError();
  const reader = message.body.getReader();
  const bytes = new Uint8Array(limit);
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > limit) {
        await reader.cancel();
        throw new RangeError();
      }
      bytes.set(value, length);
      length += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
}

export function createHandler(settings: Settings, fetcher = fetch, now = Date.now) {
  const { supabaseUrl, rateLimitMode = 'local' } = settings;
  const key = publicKey(settings);
  const jwt = settings.pinataJwt?.trim();
  const origins = settings.allowedOrigins?.split(',').map((origin) => origin.trim());
  const validOrigins = origins?.every(isOrigin);
  const allowAttempt = createLocalLimit();

  return async (req: Request): Promise<Response> => {
    const headers = new Headers({ 'Cache-Control': 'no-store', Vary: 'Origin' });
    const fail = (status: number, code: string) =>
      Response.json({ error: { code } }, { status, headers });
    const rateLimited = () => {
      headers.set('Retry-After', '60');
      return fail(429, 'rate_limited');
    };
    const origin = req.headers.get('origin');
    if (!origins || !validOrigins) return fail(503, 'server_misconfigured');
    if (origin !== null) {
      if (!origins.includes(origin)) return fail(403, 'origin_denied');
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Access-Control-Allow-Headers', corsHeaders['Access-Control-Allow-Headers']);
      headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      if (!origin || req.headers.get('access-control-request-method') !== 'POST') {
        return fail(400, 'invalid_preflight');
      }
      return new Response(null, { status: 204, headers });
    }
    if (req.method !== 'POST') {
      headers.set('Allow', 'POST, OPTIONS');
      return fail(405, 'method_not_allowed');
    }

    const authorization = req.headers.get('authorization');
    if (!authorization) return fail(401, 'authentication_required');
    const token = /^Bearer ([^\s,]+)$/i.exec(authorization)?.[1];
    if (!token) return fail(401, 'invalid_token');
    if (!supabaseUrl || !key || !jwt || !['local', 'database'].includes(rateLimitMode)) {
      return fail(503, 'server_misconfigured');
    }
    if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return fail(415, 'unsupported_media_type');
    }
    let input;
    try {
      input = parseUploadRequest(await readJson(req, 1024));
    } catch (error) {
      return error instanceof RangeError ? fail(413, 'payload_too_large') : fail(400, 'invalid_request');
    }
    if (!input) return fail(400, 'invalid_request');

    try {
      // Keep the caller's bearer on the database query so owner RLS still applies.
      const client = createClient(supabaseUrl, key, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: {
          headers: { Authorization: authorization },
          fetch: (url, init) =>
            fetcher(url, {
              ...init,
              redirect: 'error',
              signal: init?.signal ?? AbortSignal.timeout(5000),
            }),
        },
      });
      const { data: { user }, error: authError } = await client.auth.getUser(token);
      if (authError?.status === 429) return rateLimited();
      if (authError && (!authError.status || authError.status >= 500)) {
        return fail(503, 'authorization_unavailable');
      }
      if (authError || !user?.id || user.is_anonymous) return fail(401, 'invalid_token');
      if (!allowAttempt(user.id, now())) return rateLimited();

      const { data: vault, error } = await client.from('vaults')
        .select('id,owner_id,encryption_version,encryption_enabled_at,owner_key_record')
        .eq('id', input.vaultId)
        .eq('owner_id', user.id)
        .abortSignal(AbortSignal.timeout(5000))
        .maybeSingle<VaultRow>();
      if (error) return fail(503, 'authorization_unavailable');
      if (!vault || vault.id !== input.vaultId || vault.owner_id !== user.id) {
        return fail(404, 'vault_unavailable');
      }
      if (!hasInitializedEncryption(vault)) return fail(409, 'encryption_required');

      if (rateLimitMode === 'database') {
        const quota = await client.rpc('consume_upload_authorization').abortSignal(
          AbortSignal.timeout(5000),
        );
        if (quota.error || typeof quota.data !== 'boolean') {
          return fail(503, 'authorization_unavailable');
        }
        if (!quota.data) return rateLimited();
      }
    } catch {
      return fail(503, 'authorization_unavailable');
    }

    const date = Math.floor(now() / 1000);
    const uploadFileName = crypto.randomUUID() + '.enc';
    const signal = AbortSignal.timeout(5000);
    try {
      const upstream = await fetcher('https://uploads.pinata.cloud/v3/files/sign', {
        method: 'POST',
        headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
        redirect: 'error',
        signal,
        body: JSON.stringify({
          date,
          expires: UPLOAD_TTL_SECONDS,
          network: 'public',
          max_file_size: input.ciphertextSizeBytes,
          allow_mime_types: ['application/octet-stream'],
          filename: uploadFileName,
        }),
      });
      if (!upstream.ok) {
        await upstream.body?.cancel();
        return upstream.status === 429 ? rateLimited() : fail(502, 'pinata_failure');
      }
      const result = await readJson(upstream, 16 * 1024);
      if (!hasFields(result, 'data') || typeof result.data !== 'string' || result.data.includes(jwt)) {
        return fail(502, 'pinata_failure');
      }
      const grant = parseSignedUpload({
        signedUploadUrl: result.data,
        expiresAt: new Date((date + UPLOAD_TTL_SECONDS) * 1000).toISOString(),
        uploadFileName,
      }, now());
      if (!grant) return fail(502, 'pinata_failure');
      return Response.json(grant, { headers });
    } catch (error) {
      if (signal.aborted || (error instanceof DOMException && error.name === 'TimeoutError')) {
        return fail(504, 'pinata_timeout');
      }
      return fail(502, 'pinata_failure');
    }
  };
}
