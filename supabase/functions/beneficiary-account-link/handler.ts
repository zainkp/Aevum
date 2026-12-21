import { createClient } from '@supabase/supabase-js';
import { corsHeaders } from '@supabase/supabase-js/cors';
import {
  ACCOUNT_LINK_CHALLENGE_TTL_SECONDS,
  isValidDigest,
  isValidUuid,
  parseChallengeRequest,
  parseWalletLinkProof,
  type RegistrationCandidateRow,
  verifyCandidateRegistrationProof,
  verifyWalletLinkProof,
} from './proofVerification.ts';
import { createLocalLimit } from './rateLimit.ts';

export interface HandlerSettings {
  supabaseUrl?: string;
  publishableKeys?: string;
  anonKey?: string;
  serviceRoleKey?: string;
  allowedOrigins?: string;
}

const MAX_BODY_BYTES = 16 * 1024;
const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  Vary: 'Origin',
};

function publicKey(settings: HandlerSettings): string | null {
  if (settings.publishableKeys) {
    try {
      const parsed = JSON.parse(settings.publishableKeys) as Record<string, unknown>;
      if (typeof parsed.default === 'string' && parsed.default.trim().length > 0) {
        return parsed.default.trim();
      }
      const first = Object.values(parsed).find((value) =>
        typeof value === 'string' && value.trim().length > 0
      );
      if (typeof first === 'string') return first.trim();
    } catch {
      return null;
    }
  }
  return settings.anonKey && settings.anonKey.trim().length > 0 ? settings.anonKey.trim() : null;
}

function isOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && url.origin === value && !value.includes('*');
  } catch {
    return false;
  }
}

function parseAllowedOrigins(raw: string | undefined): string[] | null {
  if (!raw || raw.trim().length === 0) return null;
  const list = raw.split(',').map((item) => item.trim()).filter((item) => item.length > 0);
  if (list.length === 0 || !list.every(isOrigin)) return null;
  return list;
}

function randomChallengeNonce(): string {
  const bytes = new Uint8Array(32);
  do {
    crypto.getRandomValues(bytes);
  } while (bytes.every((byte) => byte === 0));
  return '0x' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// Cap both declared content-length and streamed bytes to prevent memory exhaustion.
async function readBoundedJson(request: Request, maxBytes: number): Promise<unknown> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await request.body?.cancel();
    throw new RangeError('Body too large');
  }
  if (!request.body) throw new SyntaxError('Missing body');
  const reader = request.body.getReader();
  const bytes = new Uint8Array(maxBytes);
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > maxBytes) {
        await reader.cancel();
        throw new RangeError('Body too large');
      }
      bytes.set(value, length);
      length += value.length;
    }
  } finally {
    reader.releaseLock();
  }
  if (length === 0) throw new SyntaxError('Empty body');
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
}

function makeBoundedFetch(fetcher: typeof fetch): typeof fetch {
  return (url, init) =>
    fetcher(url, {
      ...init,
      redirect: 'error',
      signal: init?.signal ?? AbortSignal.timeout(5000),
    });
}

export function createHandler(
  settings: HandlerSettings,
  fetcher: typeof fetch = fetch,
  now: () => number = Date.now,
) {
  const checkLimit = createLocalLimit();
  const origins = parseAllowedOrigins(settings.allowedOrigins);
  const boundedFetch = makeBoundedFetch(fetcher);

  return async (request: Request): Promise<Response> => {
    const headers = new Headers(BASE_HEADERS);
    const fail = (status: number, code: string) =>
      Response.json({ error: { code } }, { status, headers });
    const rateLimited = () => {
      headers.set('Retry-After', '60');
      return fail(429, 'rate_limited');
    };

    if (!origins) {
      return fail(503, 'server_misconfigured');
    }

    const origin = request.headers.get('origin');
    if (origin !== null) {
      if (!origins.includes(origin)) {
        return fail(403, 'origin_not_allowed');
      }
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
      headers.set(
        'Access-Control-Allow-Headers',
        corsHeaders['Access-Control-Allow-Headers'],
      );
    }

    if (request.method === 'OPTIONS') {
      if (!origin || request.headers.get('access-control-request-method') !== 'POST') {
        return fail(400, 'invalid_preflight');
      }
      return new Response(null, { status: 204, headers });
    }

    if (request.method !== 'POST') {
      headers.set('Allow', 'POST, OPTIONS');
      return fail(405, 'method_not_allowed');
    }

    const supabaseUrl = settings.supabaseUrl?.trim();
    const anonOrPublishableKey = publicKey(settings);
    const serviceRoleKey = settings.serviceRoleKey?.trim();
    if (!supabaseUrl || !anonOrPublishableKey || !serviceRoleKey) {
      return fail(503, 'server_misconfigured');
    }

    const authHeader = request.headers.get('authorization');
    if (!authHeader) {
      return fail(401, 'unauthorized');
    }
    const token = /^Bearer ([^\s,]+)$/i.exec(authHeader)?.[1];
    if (!token) {
      return fail(401, 'unauthorized');
    }

    if (
      request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !==
        'application/json'
    ) {
      return fail(415, 'unsupported_media_type');
    }

    let user: { id: string; is_anonymous?: boolean };
    try {
      const userClient = createClient(supabaseUrl, anonOrPublishableKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: { fetch: boundedFetch },
      });
      const { data: userData, error: userError } = await userClient.auth.getUser(token);
      if (userError?.status === 429) {
        return rateLimited();
      }
      if (userError && (!userError.status || userError.status >= 500)) {
        return fail(503, 'authorization_unavailable');
      }
      if (userError || !userData?.user) {
        return fail(401, 'unauthorized');
      }
      user = userData.user;
    } catch {
      return fail(503, 'authorization_unavailable');
    }

    if (!isValidUuid(user.id) || user.is_anonymous === true) {
      return fail(401, 'unauthorized');
    }

    const nowMs = now();
    if (!checkLimit(user.id, nowMs)) {
      return rateLimited();
    }

    let body: unknown;
    try {
      body = await readBoundedJson(request, MAX_BODY_BYTES);
    } catch (error) {
      return error instanceof RangeError ? fail(413, 'payload_too_large') : fail(400, 'invalid_payload');
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return fail(400, 'invalid_payload');
    }

    const payload = body as Record<string, unknown>;
    const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: boundedFetch },
    });

    // Step 1: Issue a short-lived single-use server challenge bound to user, wallet, and chain ID.
    if (payload.action === 'challenge') {
      const challengeReq = parseChallengeRequest(payload);
      if (!challengeReq) {
        return fail(400, 'invalid_challenge_request');
      }

      const { data: profileRow, error: profileError } = await serviceClient
        .from('profiles')
        .select('primary_wallet_address')
        .eq('id', user.id)
        .maybeSingle();

      if (profileError) {
        return fail(503, 'authorization_unavailable');
      }

      const profileWallet = typeof profileRow?.primary_wallet_address === 'string'
        ? profileRow.primary_wallet_address.trim()
        : '';
      if (!profileWallet) {
        return fail(403, 'wallet_not_verified');
      }
      if (profileWallet.toLowerCase() !== challengeReq.beneficiaryWallet.toLowerCase()) {
        return fail(403, 'wallet_mismatch');
      }

      const nonce = randomChallengeNonce();
      const { data: challenge, error: challengeError } = await serviceClient.rpc(
        'issue_beneficiary_link_challenge',
        {
          p_beneficiary_user_id: user.id,
          p_beneficiary_wallet: challengeReq.beneficiaryWallet.toLowerCase(),
          p_chain_id: challengeReq.chainId,
          p_nonce: nonce,
          p_ttl_seconds: ACCOUNT_LINK_CHALLENGE_TTL_SECONDS,
        },
      );

      if (challengeError || !challenge || typeof challenge !== 'object' || Array.isArray(challenge)) {
        const message = challengeError?.message ?? '';
        if (message.includes('does not match')) {
          return fail(403, 'wallet_mismatch');
        }
        return fail(503, 'challenge_unavailable');
      }

      return Response.json(challenge, { headers });
    }

    // Step 2: Verify the signed server-issued challenge + registration proofs and persist atomically.
    const allowedBodyKeys = new Set(['action', 'walletProof', 'invitationDigest']);
    if (!Object.keys(payload).every((key) => allowedBodyKeys.has(key))) {
      return fail(400, 'invalid_payload');
    }
    if (payload.action !== undefined && payload.action !== 'verify') {
      return fail(400, 'invalid_payload');
    }

    const proof = parseWalletLinkProof(payload.walletProof);
    if (!proof) {
      return fail(400, 'invalid_wallet_proof');
    }

    let invitationDigest: string | null = null;
    if (payload.invitationDigest !== undefined && payload.invitationDigest !== null) {
      if (!isValidDigest(payload.invitationDigest)) {
        return fail(400, 'invalid_invitation_digest');
      }
      invitationDigest = payload.invitationDigest.toLowerCase();
    }

    const nowSeconds = Math.floor(nowMs / 1000);
    if (!verifyWalletLinkProof(proof, user.id, nowSeconds)) {
      return fail(403, 'wallet_proof_verification_failed');
    }

    const { data: profileRow, error: profileError } = await serviceClient
      .from('profiles')
      .select('primary_wallet_address')
      .eq('id', user.id)
      .maybeSingle();

    if (profileError) {
      return fail(503, 'authorization_unavailable');
    }

    const profileWallet = typeof profileRow?.primary_wallet_address === 'string'
      ? profileRow.primary_wallet_address.trim()
      : '';
    if (!profileWallet) {
      return fail(403, 'wallet_not_verified');
    }
    if (profileWallet.toLowerCase() !== proof.beneficiary.toLowerCase()) {
      return fail(403, 'wallet_mismatch');
    }

    const { data: candidateData, error: candidateError } = await serviceClient
      .from('vault_beneficiaries')
      .select(
        'id, vault_id, owner_id, wallet_address, enrollment_generation, encryption_key_version, encryption_key_registered_at, public_encryption_key, public_key_fingerprint, registration_proof',
      )
      .ilike('wallet_address', proof.beneficiary)
      .neq('owner_id', user.id)
      .eq('encryption_key_version', 1)
      .not('encryption_key_registered_at', 'is', null)
      .not('registration_proof', 'is', null);

    if (candidateError) {
      return fail(503, 'authorization_unavailable');
    }

    const rawCandidates =
      (Array.isArray(candidateData) ? candidateData : []) as RegistrationCandidateRow[];
    const vaultIds = [...new Set(rawCandidates.map((row) => row.vault_id).filter(isValidUuid))];
    const vaultById = new Map<string, NonNullable<RegistrationCandidateRow['vault']>>();

    if (vaultIds.length > 0) {
      const { data: vaultRows, error: vaultError } = await serviceClient
        .from('vaults')
        .select('id, owner_id, owner_wallet_address, chain_id, contract_address, on_chain_vault_id')
        .in('id', vaultIds);
      if (vaultError) {
        return fail(503, 'authorization_unavailable');
      }
      for (const row of Array.isArray(vaultRows) ? vaultRows : []) {
        if (row && typeof row.id === 'string') {
          vaultById.set(row.id, row as NonNullable<RegistrationCandidateRow['vault']>);
        }
      }
    }

    const filteredCandidates = rawCandidates.filter((row) => {
      if (!invitationDigest) return true;
      const proofObj = row.registration_proof as { invitationDigest?: unknown } | null;
      return typeof proofObj?.invitationDigest === 'string' &&
        proofObj.invitationDigest.toLowerCase() === invitationDigest;
    });

    const verifiedRegistrationIds: string[] = [];
    for (const row of filteredCandidates) {
      const vault = vaultById.get(row.vault_id);
      if (!vault) continue;
      const valid = await verifyCandidateRegistrationProof(
        { ...row, vault },
        proof.beneficiary,
      );
      if (valid) {
        verifiedRegistrationIds.push(row.id);
      }
    }

    if (filteredCandidates.length > 0 && verifiedRegistrationIds.length === 0) {
      return fail(403, 'invalid_registration_proof');
    }

    const { data: linkedCount, error: rpcError } = await serviceClient.rpc(
      'link_beneficiary_account_verified',
      {
        p_beneficiary_user_id: user.id,
        p_wallet_proof: proof,
        p_verified_registration_ids: verifiedRegistrationIds,
        p_invitation_digest: invitationDigest,
      },
    );

    if (rpcError || typeof linkedCount !== 'number') {
      const message = rpcError?.message ?? '';
      if (message.includes('nonce has already been used')) {
        return fail(409, 'nonce_reused');
      }
      if (message.includes('does not match')) {
        return fail(403, 'wallet_mismatch');
      }
      if (message.includes('challenge is invalid')) {
        return fail(403, 'challenge_invalid_or_expired');
      }
      if (message.includes('expired') || message.includes('Invalid wallet')) {
        return fail(403, 'wallet_proof_verification_failed');
      }
      return fail(503, 'link_persistence_failed');
    }

    return Response.json(
      {
        linkedCount,
        verifiedAt: new Date(nowMs).toISOString(),
        beneficiary: proof.beneficiary.toLowerCase(),
      },
      { headers },
    );
  };
}
