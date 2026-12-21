import type { IncomingMessage, ServerResponse } from 'node:http';
import { ReleaseAuthError } from './chainVerifier.ts';
import type { createReleaseService } from './releaseService.ts';

const MAX_BODY_BYTES = 64 * 1024;

function isOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && url.origin === value && !value.includes('*');
  } catch {
    return false;
  }
}

async function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) {
    throw new ReleaseAuthError(413, 'payload_too_large', 'Request body exceeds 64 KiB limit.');
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > limit) {
      throw new ReleaseAuthError(413, 'payload_too_large', 'Request body exceeds 64 KiB limit.');
    }
    chunks.push(buf);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ReleaseAuthError(400, 'invalid_json', 'Malformed JSON body.');
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(json);
}

export function createReleaseHttpHandler(
  service: ReturnType<typeof createReleaseService>,
  allowedOrigins: string[]
) {
  const validOrigins = allowedOrigins.length > 0 && allowedOrigins.every(isOrigin);

  return async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Origin');

    const fail = (status: number, code: string, message: string, details?: Record<string, unknown>) =>
      sendJson(res, status, { error: { code, message, ...(details ? { details } : {}) } });

    if (!validOrigins) {
      return fail(503, 'server_misconfigured', 'Allowed origins are not configured.');
    }

    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (!allowedOrigins.includes(origin)) {
        return fail(403, 'origin_denied', 'Origin is not allowed.');
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'content-type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/health') {
      const descriptor = service.getPublicDescriptor();
      return sendJson(res, 200, {
        ok: true,
        chainId: descriptor.chainId,
        contractAddress: descriptor.contractAddress,
        confirmationsRequired: descriptor.confirmationsRequired,
        releaseKeyId: descriptor.releaseKeyId,
        releaseKeyFingerprint: descriptor.releaseKeyFingerprint,
      });
    }

    if (req.method === 'GET' && url.pathname === '/v1/release-key') {
      return sendJson(res, 200, service.getPublicDescriptor());
    }

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'GET, POST, OPTIONS');
      return fail(405, 'method_not_allowed', 'Method not allowed.');
    }

    const contentType = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
    if (contentType !== 'application/json') {
      return fail(415, 'unsupported_media_type', 'Expected application/json.');
    }

    try {
      const body = await readJsonBody(req, MAX_BODY_BYTES);
      if (url.pathname === '/v1/release-envelopes') {
        const result = await service.registerReleaseEnvelope(body);
        return sendJson(res, result.created ? 201 : 200, result);
      }
      if (url.pathname === '/v1/retire-generation') {
        const result = await service.retireGeneration(body);
        return sendJson(res, 200, result);
      }
      if (url.pathname === '/v1/release') {
        const result = await service.requestKeyRelease(body);
        return sendJson(res, 200, result);
      }
      if (url.pathname === '/v1/recovery/assets') {
        const result = await service.listAuthorizedRecoveryAssets(body);
        return sendJson(res, 200, result);
      }
      if (url.pathname === '/v1/inheritance/verify-link') {
        const result = await service.verifyBeneficiaryAccountLink(body);
        return sendJson(res, 200, result);
      }
      return fail(404, 'not_found', 'Unknown endpoint.');
    } catch (error) {
      if (error instanceof ReleaseAuthError) {
        return fail(error.status, error.code, error.message, error.details);
      }
      return fail(500, 'internal_error', 'Release request failed.');
    }
  };
}
