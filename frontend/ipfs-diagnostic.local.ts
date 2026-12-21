import { supabase } from './src/lib/supabase';
import { isFileCid } from './src/services/ipfsCid';

const button = document.querySelector<HTMLButtonElement>('#probe')!;
const result = document.querySelector<HTMLPreElement>('#result')!;
const enabled = import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const report = (details: Record<string, unknown>) => {
  result.textContent = JSON.stringify(details, null, 2);
};

button.disabled = !enabled;
button.addEventListener('click', async () => {
  if (!enabled || button.disabled) return;
  button.disabled = true;
  const details: Record<string, unknown> = {
    category: 'checking', httpStatus: null, redirect: 'unknown', contentType: null, declaredBytes: null,
    responseBytes: null,
  };
  report(details);
  const finish = (category: string) => { details.category = category; };
  try {
    const setting = import.meta.env.VITE_PINATA_GATEWAY;
    const gateway = setting && /^https:\/\/[a-z0-9.:[\]-]+\/?$/i.test(setting) ? URL.parse(setting) : null;
    if (!gateway || gateway.protocol !== 'https:' || !gateway.hostname || gateway.username || gateway.password) {
      return finish(setting ? 'invalid-gateway-origin' : 'gateway-not-configured');
    }
    if (!supabase) return finish('supabase-not-configured');
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || !auth.user || auth.user.is_anonymous) return finish('owner-session-required');
    const owner = auth.user.id;
    const { data: vaults, error: vaultError } = await supabase.from('vaults')
      .select('id').eq('owner_id', owner).order('created_at', { ascending: false }).limit(1)
      .abortSignal(AbortSignal.timeout(15_000));
    if (vaultError || !vaults?.length) return finish('owned-vault-unavailable');
    const vault = vaults[0].id;
    const { data: assets, error: assetError } = await supabase.from('assets')
      .select('owner_id,vault_id,ipfs_cid').eq('owner_id', owner).eq('vault_id', vault)
      .eq('encryption_version', 1).eq('storage_status', 'encrypted_ipfs').eq('file_size_bytes', 20)
      .limit(2).abortSignal(AbortSignal.timeout(15_000));
    if (assetError || !assets?.length) return finish('test-asset-unavailable');
    if (assets.length !== 1) return finish('multiple-test-asset-matches');
    const [asset] = assets;
    if (asset.owner_id !== owner || asset.vault_id !== vault || !isFileCid(asset.ipfs_cid)) {
      return finish('invalid-asset-reference');
    }
    const signal = AbortSignal.timeout(30_000);
    try {
      // Manual response type detects a redirect without contacting its destination.
      const response = await fetch(gateway.origin + '/ipfs/' + asset.ipfs_cid, {
        method: 'GET', mode: 'cors', credentials: 'omit', redirect: 'manual', cache: 'no-store',
        referrerPolicy: 'no-referrer', signal,
      });
      if (response.type === 'opaqueredirect') {
        details.redirect = 'detected';
        return finish('gateway-redirect');
      }
      details.redirect = 'none';
      details.httpStatus = response.status;
      const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
      if (mime && /^[a-z0-9.+-]{1,64}\/[a-z0-9.+-]{1,64}$/.test(mime)) details.contentType = mime;
      const length = response.headers.get('content-length');
      if (length && /^\d{1,12}$/.test(length)) details.declaredBytes = Number(length);
      if (response.status !== 200 || !response.body) {
        void response.body?.cancel().catch(() => {});
        return finish(response.status === 200 ? 'empty-response' : 'provider-http-error');
      }
      const reader = response.body.getReader();
      let bytes = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > 36) {
            details.responseBytesAtLeast = bytes;
            return finish('oversized-response');
          }
        }
        details.responseBytes = bytes;
        return finish(bytes === 36 && (details.declaredBytes === null || details.declaredBytes === 36)
          ? 'ciphertext-length-verified' : 'response-length-mismatch');
      } finally {
        void reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    } catch {
      return finish(signal.aborted ? 'gateway-timeout' : 'browser-network-or-cors-error');
    }
  } catch {
    finish('diagnostic-error');
  } finally {
    report(details);
    button.disabled = false;
  }
});
