import assert from 'node:assert/strict';
import { createHandler } from './handler.ts';

const url = 'https://synthetic.invalid/functions/v1/pinata-signed-upload';
const origin = 'https://app.example.test';
const owner = crypto.randomUUID();
const vaultId = crypto.randomUUID();
const now = 1_800_000_000_987;
const settings = {
  supabaseUrl: 'https://synthetic.invalid',
  publishableKeys: JSON.stringify({ default: 'sb_publishable_synthetic' }),
  anonKey: 'synthetic-anon',
  pinataJwt: 'synthetic-pinata-credential',
  allowedOrigins: 'http://localhost:5173, ' + origin,
};
const headers = { origin, authorization: 'Bearer synthetic-access', 'content-type': 'application/json' };
const payload = { vaultId, ciphertextSizeBytes: 12345 };
const record = {
  version: 1,
  purpose: 'owner-key-check',
  algorithm: 'AES-256-GCM',
  iv: btoa('i'.repeat(12)),
  tag: btoa('t'.repeat(16)),
  kdf: {
    version: 1,
    algorithm: 'PBKDF2',
    hash: 'SHA-256',
    iterations: 600000,
    salt: btoa('s'.repeat(16)),
  },
};
const row = {
  id: vaultId,
  owner_id: owner,
  encryption_version: 1,
  encryption_enabled_at: new Date(now).toISOString(),
  owner_key_record: record,
};
const signed = 'https://uploads.pinata.cloud/v3/files/' + crypto.randomUUID() +
  '?X-Date=1800000000&X-Expires=60&X-Signature=synthetic';

function post(body: unknown = payload, extra: HeadersInit = {}) {
  const requestHeaders = new Headers(headers);
  new Headers(extra).forEach((value, key) => requestHeaders.set(key, value));
  return new Request(url, { method: 'POST', headers: requestHeaders, body: JSON.stringify(body) });
}

// Use the real Supabase Auth and PostgREST clients over a transport with no network access.
function setup(options: {
  settings?: Parameters<typeof createHandler>[0];
  auth?: () => Response;
  vaults?: () => Response;
  quota?: () => Response;
  pinata?: (request: Request) => Response | Promise<Response>;
  clock?: () => number;
} = {}) {
  const calls: Request[] = [];
  const transport: typeof fetch = (input, init) => {
    const request = new Request(input, init);
    calls.push(request);
    const target = new URL(request.url);
    if (target.origin === settings.supabaseUrl) {
      switch (target.pathname) {
        case '/auth/v1/user':
          return Promise.resolve(
            options.auth?.() ?? Response.json({ id: owner, role: 'authenticated' }),
          );
        case '/rest/v1/vaults':
          return Promise.resolve(options.vaults?.() ?? Response.json([row]));
        case '/rest/v1/rpc/consume_upload_authorization':
          return Promise.resolve(options.quota?.() ?? Response.json(true));
      }
    }
    if (request.url === 'https://uploads.pinata.cloud/v3/files/sign') {
      return Promise.resolve(options.pinata?.(request) ?? Response.json({ data: signed }));
    }
    throw new Error('Unexpected destination');
  };
  return {
    calls,
    handle: createHandler({ ...settings, ...options.settings }, transport, options.clock ?? (() => now)),
  };
}

async function checkError(response: Response, status: number, code: string) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { error: { code } });
}

Deno.test('verified owner, RLS context, public Pinata restrictions and minimal 60-second grant', async () => {
  const { handle, calls } = setup();
  const response = await handle(post());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  assert.equal(response.headers.get('vary'), 'Origin');
  assert.equal(calls.length, 3);
  const [auth, vault, pinata] = calls;
  assert.equal(auth.url, settings.supabaseUrl + '/auth/v1/user');
  for (const req of [auth, vault]) {
    assert.equal(req.headers.get('authorization'), headers.authorization);
    assert.equal(req.headers.get('apikey'), 'sb_publishable_synthetic');
  }
  assert.equal(vault.method, 'GET');
  assert.deepEqual(Object.fromEntries(new URL(vault.url).searchParams), {
    id: 'eq.' + vaultId,
    owner_id: 'eq.' + owner,
    select: 'id,owner_id,encryption_version,encryption_enabled_at,owner_key_record',
  });
  assert.equal(pinata.method, 'POST');
  assert.equal(pinata.redirect, 'error');
  assert.equal(pinata.headers.get('authorization'), 'Bearer ' + settings.pinataJwt);
  assert.equal(pinata.headers.get('content-type'), 'application/json');
  assert.equal(pinata.headers.has('apikey'), false);
  const grant = await response.json();
  assert.match(grant.uploadFileName, /^[a-f0-9-]{36}\.enc$/);
  assert.deepEqual(await pinata.json(), {
    date: 1800000000,
    expires: 60,
    network: 'public',
    max_file_size: payload.ciphertextSizeBytes,
    allow_mime_types: ['application/octet-stream'],
    filename: grant.uploadFileName,
  });
  assert.deepEqual(grant, {
    signedUploadUrl: signed,
    expiresAt: new Date(1800000060000).toISOString(),
    uploadFileName: grant.uploadFileName,
  });
  assert.ok(!JSON.stringify(grant).includes(settings.pinataJwt));
  const second = await (await handle(post())).json();
  assert.notEqual(grant.uploadFileName, second.uploadFileName);
});

Deno.test('missing or malformed authorization stops before any fetch', async () => {
  const { handle, calls } = setup();
  const request = post();
  request.headers.delete('authorization');
  await checkError(await handle(request), 401, 'authentication_required');
  for (const authorization of ['Basic synthetic', 'Bearer bad token', 'Bearer a, Bearer b']) {
    await checkError(await handle(post(payload, { authorization })), 401, 'invalid_token');
  }
  assert.equal(calls.length, 0);
});

Deno.test('expired session or anonymous user cannot reach PostgREST', async () => {
  for (
    const auth of [
      () => Response.json({ message: 'sensitive auth details' }, { status: 401 }),
      () => Response.json({ id: owner, is_anonymous: true }),
    ]
  ) {
    const { handle, calls } = setup({ auth });
    await checkError(await handle(post()), 401, 'invalid_token');
    assert.equal(calls.length, 1);
  }
});

for (
  const [name, rows] of [
    ['missing vault', []],
    ['another owner', [{ ...row, owner_id: crypto.randomUUID() }]],
    ['different vault', [{ ...row, id: crypto.randomUUID() }]],
  ] as const
) {
  Deno.test(name + ' gives the same unavailable response', async () => {
    const { handle, calls } = setup({ vaults: () => Response.json(rows) });
    await checkError(await handle(post()), 404, 'vault_unavailable');
    assert.equal(calls.length, 2);
  });
}

Deno.test('database errors fail closed and hide details', async () => {
  const { handle, calls } = setup({
    vaults: () => Response.json({ message: 'sensitive details' }, { status: 403 }),
  });
  await checkError(await handle(post()), 503, 'authorization_unavailable');
  assert.equal(calls.length, 2);
});

Deno.test('uninitialized or invalid v1 encryption blocks signing', async () => {
  for (
    const invalid of [
      { encryption_version: null, encryption_enabled_at: null, owner_key_record: null },
      { encryption_version: 2 },
      { encryption_enabled_at: null },
      { encryption_enabled_at: 'invalid' },
      { owner_key_record: {} },
      { owner_key_record: { ...record, unknown: true } },
      { owner_key_record: { ...record, tag: 'x' } },
      { owner_key_record: { ...record, iv: '!'.repeat(16) } },
      { owner_key_record: { ...record, kdf: { ...record.kdf, iterations: 1 } } },
    ]
  ) {
    const { handle, calls } = setup({ vaults: () => Response.json([{ ...row, ...invalid }]) });
    await checkError(await handle(post()), 409, 'encryption_required');
    assert.equal(calls.length, 2);
  }
});

for (const ciphertextSizeBytes of [17, 10485776]) {
  Deno.test('accepts and caps signing at ' + ciphertextSizeBytes + ' ciphertext bytes', async () => {
    const { handle, calls } = setup();
    assert.equal((await handle(post({ vaultId, ciphertextSizeBytes }))).status, 200);
    assert.equal((await calls[2].json()).max_file_size, ciphertextSizeBytes);
  });
}

Deno.test('rejects invalid UUIDs, sizes, shapes, unknown fields and client metadata', async () => {
  const { handle, calls } = setup();
  for (
    const body of [
      null,
      [],
      {},
      { vaultId },
      { ...payload, vaultId: 'draft' },
      { ...payload, vaultId: '0'.repeat(36) },
      ...[0, -1, 16, 10485777, 17.5, '17', null].map((ciphertextSizeBytes) => ({
        vaultId,
        ciphertextSizeBytes,
      })),
      ...['ownerId', 'filename', 'passphrase', 'file', 'key', 'email', 'other'].map((k) => ({
        ...payload,
        [k]: 'x',
      })),
    ]
  ) {
    await checkError(await handle(post(body)), 400, 'invalid_request');
  }
  assert.equal(calls.length, 0);
});

Deno.test('rejects malformed JSON, invalid UTF-8, non-JSON and excessive declared or streamed bytes', async () => {
  const { handle, calls } = setup();
  for (const body of ['{', new Uint8Array([0xff])]) {
    await checkError(
      await handle(new Request(url, { method: 'POST', headers, body })),
      400,
      'invalid_request',
    );
  }
  await checkError(
    await handle(post(payload, { 'content-type': 'text/plain' })),
    415,
    'unsupported_media_type',
  );
  await checkError(await handle(post(payload, { 'content-length': '1025' })), 413, 'payload_too_large');
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(1000));
      controller.enqueue(new Uint8Array(25));
      controller.close();
    },
  });
  await checkError(
    await handle(new Request(url, { method: 'POST', headers, body: stream })),
    413,
    'payload_too_large',
  );
  assert.equal(calls.length, 0);
});

Deno.test('missing secrets, invalid public key configuration or wildcard origins fail closed', async () => {
  for (
    const override of [
      { pinataJwt: ' ' },
      { allowedOrigins: '' },
      { allowedOrigins: '*' },
      { publishableKeys: 'invalid' },
      { supabaseUrl: '' },
      { rateLimitMode: 'unknown' },
    ]
  ) {
    const { handle, calls } = setup({ settings: override });
    await checkError(await handle(post()), 503, 'server_misconfigured');
    assert.equal(calls.length, 0);
  }
});

Deno.test('legacy anon project key still requires the user bearer', async () => {
  const { handle, calls } = setup({ settings: { publishableKeys: undefined } });
  const req = post();
  req.headers.delete('origin');
  assert.equal((await handle(req)).status, 200);
  assert.equal(calls[1].headers.get('apikey'), settings.anonKey);
  assert.equal(calls[1].headers.get('authorization'), headers.authorization);
});

Deno.test('only exact browser origins may request signing or preflight', async () => {
  const { handle, calls } = setup();
  for (const bad of [origin + '.invalid', 'http://app.example.test', 'null', origin + ':8443']) {
    for (const method of ['OPTIONS', 'POST']) {
      const res = await handle(new Request(url, { method, headers: { origin: bad } }));
      await checkError(res, 403, 'origin_denied');
      assert.equal(res.headers.get('access-control-allow-origin'), null);
    }
  }
  assert.equal(calls.length, 0);
});

Deno.test('POST preflight permits Supabase headers without user credentials', async () => {
  const { handle, calls } = setup();
  const preflight = (method: string) =>
    handle(
      new Request(url, {
        method: 'OPTIONS',
        headers: { origin: 'http://localhost:5173', 'access-control-request-method': method },
      }),
    );
  const response = await preflight('POST');
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  assert.equal(response.headers.get('access-control-allow-methods'), 'POST, OPTIONS');
  for (const name of ['authorization', 'content-type', 'x-client-info', 'apikey']) {
    assert.ok(response.headers.get('access-control-allow-headers')?.includes(name));
  }
  await checkError(await preflight('DELETE'), 400, 'invalid_preflight');
  assert.equal(calls.length, 0);
});

Deno.test('only POST can request signing', async () => {
  const { handle, calls } = setup();
  const res = await handle(new Request(url, { headers }));
  await checkError(res, 405, 'method_not_allowed');
  assert.equal(res.headers.get('allow'), 'POST, OPTIONS');
  assert.equal(calls.length, 0);
});

Deno.test('Pinata non-success, network errors and malformed payloads remain private', async () => {
  for (
    const pinata of [
      () => new Response(settings.pinataJwt, { status: 403 }),
      () => {
        throw new Error('sensitive body');
      },
      () => new Response('not JSON'),
      () => Response.json({ data: { url: signed } }),
      () => Response.json({ data: signed + settings.pinataJwt }),
      () => Response.json({ data: signed + 'x'.repeat(17000) }),
    ]
  ) {
    const { handle } = setup({ pinata });
    await checkError(await handle(post()), 502, 'pinata_failure');
  }
});

Deno.test('rejects unsafe or inconsistent signed URLs', async () => {
  for (
    const data of [
      'garbage',
      signed.replace('https:', 'http:'),
      signed.replace('.cloud', '.cloud.invalid'),
      signed.replace('.cloud', '.cloud:8080'),
      signed.replace('uploads', 'user@uploads'),
      signed.split('?')[0],
      signed + '#fragment',
      signed.replace('Expires=60', 'Expires=600'),
      signed.replace('1800000000', '1700000000'),
    ]
  ) {
    const { handle } = setup({ pinata: () => Response.json({ data }) });
    await checkError(await handle(post()), 502, 'pinata_failure');
  }
});

Deno.test('Auth and Pinata throttling return a safe 429', async () => {
  const limited = () => Response.json({ message: 'upstream details' }, { status: 429 });
  for (const options of [{ auth: limited }, { pinata: limited }]) {
    const { handle } = setup(options);
    await checkError(await handle(post()), 429, 'rate_limited');
  }
});

Deno.test('the actual Pinata timeout signal aborts a stalled request with a sanitized 504', async () => {
  const { handle } = setup({
    pinata: ({ signal }) =>
      new Promise<Response>((_, reject) => {
        const watchdog = setTimeout(() => reject(new Error('missing timeout')), 7000);
        signal.addEventListener('abort', () => {
          clearTimeout(watchdog);
          reject(signal.reason);
        }, { once: true });
      }),
  });
  await checkError(await handle(post()), 504, 'pinata_timeout');
});

Deno.test('instance quota counts authenticated attempts and resets at the next minute', async () => {
  let time = now;
  const { handle, calls } = setup({ clock: () => time, vaults: () => Response.json([]) });
  for (let i = 0; i < 10; i++) assert.equal((await handle(post())).status, 404);
  const limited = await handle(post());
  await checkError(limited, 429, 'rate_limited');
  assert.equal(limited.headers.get('retry-after'), '60');
  assert.equal(calls.length, 21);
  time += 60000;
  assert.equal((await handle(post())).status, 404);
});

Deno.test('database mode uses the caller and requires explicit approval from the quota RPC', async () => {
  for (const result of [true, false, null, 'error']) {
    const { handle, calls } = setup({
      settings: { rateLimitMode: 'database' },
      quota: () => Response.json(result, { status: result === 'error' ? 404 : 200 }),
    });
    const response = await handle(post());
    assert.equal(calls[2].headers.get('authorization'), headers.authorization);
    assert.equal(calls[2].method, 'POST');
    assert.equal(calls.length, result === true ? 4 : 3);
    if (result === true) assert.equal(response.status, 200);
    else if (result === false) await checkError(response, 429, 'rate_limited');
    else await checkError(response, 503, 'authorization_unavailable');
  }
});
