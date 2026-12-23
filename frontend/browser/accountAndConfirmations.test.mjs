import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Wallet, id } from 'ethers';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { AEVUM_VAULT_DEFAULT_ADDRESS } from '../src/contracts/aevumVault.ts';

function fakeSession(user) {
  const payload = Buffer.from(JSON.stringify({
    sub: user.id,
    aud: 'authenticated',
    role: 'authenticated',
    email: user.email,
    exp: Math.floor(Date.now() / 1000) + 3600,
  })).toString('base64url');
  return {
    access_token: `hdr.${payload}.sig`,
    refresh_token: 'synthetic-refresh-token',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user,
  };
}

test('email change, wallet disconnect confirmation, and beneficiary removal confirmation', { timeout: 90_000 }, async (t) => {
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    envFile: false,
    logLevel: 'error',
    cacheDir: 'node_modules/.vite-account-confirm-tests',
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://synthetic.invalid'),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('sb_publishable_synthetic'),
    },
    server: { host: '127.0.0.1', port: 5288, hmr: false, watch: null },
  });
  await server.listen();
  t.after(() => server.close());

  const base = new URL(server.resolvedUrls.local[0]).origin;
  const channel = existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe') ? 'chrome' :
    existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe') ? 'msedge' : undefined;
  const browser = await chromium.launch({
    channel,
    headless: true,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  t.after(() => browser.close());

  const ownerWallet = Wallet.createRandom();
  const beneficiaryWallet = Wallet.createRandom();
  const ownerId = crypto.randomUUID();
  const vaultId = crypto.randomUUID();
  const beneficiaryId = crypto.randomUUID();
  const onChainVaultId = id(vaultId);

  let authUser = {
    id: ownerId,
    aud: 'authenticated',
    role: 'authenticated',
    email: 'owner@example.invalid',
    email_confirmed_at: '2026-01-01T00:00:00Z',
    new_email: null,
    user_metadata: { full_name: 'Owner Example' },
    app_metadata: { provider: 'email', providers: ['email'] },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
  let savedWalletAddress = ownerWallet.address.toLowerCase();
  let beneficiaryRow = {
    id: beneficiaryId,
    vault_id: vaultId,
    owner_id: ownerId,
    name: 'Meera Mehta',
    relationship: 'Mother',
    email: 'meera@example.invalid',
    personal_note: null,
    wallet_address: beneficiaryWallet.address.toLowerCase(),
    is_synced_on_chain: true,
    status: 'invited',
    invited_at: '2026-01-02T00:00:00Z',
    public_encryption_key: null,
    public_key_fingerprint: null,
    encryption_key_registered_at: null,
    encryption_key_version: null,
  };

  let failNextDisconnect = false;
  let failNextBeneficiaryDelete = false;
  const requests = {
    updateUser: [],
    profileUpdates: [],
    vaultWalletUpdates: [],
    beneficiaryDeletes: 0,
  };

  const context = await browser.newContext({ baseURL: base, serviceWorkers: 'block' });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  await page.addInitScript(({ storageKey, session, walletAddress }) => {
    window.localStorage.setItem(storageKey, JSON.stringify(session));
    window.ethereum = {
      isMetaMask: true,
      request: async ({ method }) => {
        if (method === 'eth_accounts') return [walletAddress];
        if (method === 'eth_chainId') return '0x7a69';
        if (method === 'eth_getCode') return '0x';
        throw new Error(`Unsupported mock RPC method: ${method}`);
      },
      on: () => {},
      removeListener: () => {},
    };
  }, {
    storageKey: 'sb-synthetic-auth-token',
    session: fakeSession(authUser),
    walletAddress: ownerWallet.address,
  });

  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === base) return route.continue();
    if (url.origin !== 'https://synthetic.invalid') return route.abort();

    const corsHeaders = {
      'access-control-allow-origin': base,
      'access-control-allow-headers': req.headers()['access-control-request-headers'] ?? '*',
      'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    };
    if (req.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: corsHeaders });
    }

    const json = (body, status = 200) => route.fulfill({
      status,
      contentType: 'application/json',
      headers: corsHeaders,
      body: JSON.stringify(body),
    });

    const wantsObject = (req.headers().accept ?? '').includes('object');
    const method = req.method();
    if (url.pathname === '/auth/v1/user') {
      if (method === 'GET') {
        return json(authUser);
      }
      if (method === 'PUT') {
        const body = req.postDataJSON();
        requests.updateUser.push(body);
        authUser = {
          ...authUser,
          new_email: body.email,
          email_change_sent_at: new Date().toISOString(),
        };
        return json(authUser);
      }
    }

    if (url.pathname === '/auth/v1/token') {
      return json(fakeSession(authUser));
    }

    if (url.pathname === '/rest/v1/profiles') {
      if (method === 'GET') {
        const row = { primary_wallet_address: savedWalletAddress };
        return json(wantsObject ? row : [row]);
      }
      if (method === 'PATCH') {
        const body = req.postDataJSON();
        requests.profileUpdates.push(body);
        if (failNextDisconnect && 'primary_wallet_address' in body) {
          failNextDisconnect = false;
          return json({ message: 'Mock disconnect failure' }, 500);
        }
        if ('primary_wallet_address' in body) {
          savedWalletAddress = body.primary_wallet_address;
        }
        const row = { id: ownerId, ...body };
        return json(wantsObject ? row : [row]);
      }
    }

    if (url.pathname === '/rest/v1/vaults') {
      const vaultRow = {
        id: vaultId,
        owner_id: ownerId,
        owner_wallet_address: savedWalletAddress,
        checkin_interval_days: 30,
        grace_period_days: 14,
        last_checkin_at: null,
        checklist_dismissed: false,
        on_chain_vault_id: onChainVaultId,
        chain_id: 31337,
        contract_address: AEVUM_VAULT_DEFAULT_ADDRESS.toLowerCase(),
        status: 'active',
        owner_key_record: null,
        encryption_version: null,
        encryption_enabled_at: null,
      };
      if (method === 'GET') {
        return json(wantsObject ? vaultRow : [vaultRow]);
      }
      if (method === 'PATCH') {
        const body = req.postDataJSON();
        if ('owner_wallet_address' in body) {
          requests.vaultWalletUpdates.push(body);
        }
        const row = { ...vaultRow, ...body };
        return json(wantsObject ? row : [row]);
      }
    }

    if (url.pathname === '/rest/v1/vault_beneficiaries') {
      if (method === 'GET') {
        return json(wantsObject ? beneficiaryRow : (beneficiaryRow ? [beneficiaryRow] : []));
      }
      if (method === 'DELETE') {
        requests.beneficiaryDeletes += 1;
        if (failNextBeneficiaryDelete) {
          failNextBeneficiaryDelete = false;
          return json({ message: 'Mock beneficiary delete failure' }, 500);
        }
        beneficiaryRow = null;
        return route.fulfill({ status: 204, headers: corsHeaders, body: '' });
      }
    }

    if (url.pathname === '/rest/v1/assets') return json([]);
    if (url.pathname === '/rest/v1/vault_check_ins') return json([]);
    if (url.pathname === '/rest/v1/activity_events') {
      if (method === 'POST') {
        const body = req.postDataJSON();
        const saved = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...body };
        return json(wantsObject ? saved : [saved], 201);
      }
      return json([]);
    }
    if (url.pathname === '/rest/v1/asset_release_envelopes') return json([]);

    return json([]);
  });

  // 1. Email change validation, pending state, and confirmed refresh
  await page.goto('/recovery', { waitUntil: 'domcontentloaded' });
  const emailCard = page.locator('#account-email');
  await emailCard.getByText('owner@example.invalid').waitFor();

  const emailInput = emailCard.getByLabel('New email address');
  const emailSubmit = emailCard.getByRole('button', { name: 'Change email address' });

  // Unchanged email rejected locally without calling Auth API
  await emailInput.fill('OWNER@example.invalid');
  await emailSubmit.click();
  await emailCard.getByRole('alert').getByText(/different from your current/i).waitFor();
  assert.equal(requests.updateUser.length, 0);

  // Requesting a valid new email keeps current verified email displayed and shows pending banner
  await emailInput.fill('next-owner@example.invalid');
  await emailSubmit.click();
  await emailCard.getByText('Email change pending confirmation').waitFor();
  assert.equal(requests.updateUser.length, 1);
  assert.equal(requests.updateUser[0].email, 'next-owner@example.invalid');
  assert.equal(requests.profileUpdates.length, 0, 'Unconfirmed email must not update profiles.email');
  assert.match(await emailCard.locator('dl').innerText(), /owner@example\.invalid/);
  assert.match(await emailCard.locator('dl').innerText(), /next-owner@example\.invalid/);

  // Confirmed email refresh updates Auth state and syncs profiles.email once
  authUser = {
    ...authUser,
    email: 'next-owner@example.invalid',
    new_email: null,
  };
  await emailCard.getByRole('button', { name: 'Refresh status' }).click();
  await emailCard.getByText('Your registered email address has been confirmed and refreshed.').waitFor();
  assert.match(await emailCard.locator('dl').innerText(), /next-owner@example\.invalid/);
  assert.equal(await emailCard.getByText('Email change pending confirmation').count(), 0);
  assert.ok(
    requests.profileUpdates.some((patch) => patch.email === 'next-owner@example.invalid'),
    'Confirmed email should sync to public.profiles'
  );

  // 2. Wallet disconnect confirmation (Recovery Settings & Topbar)
  await page.getByRole('button', { name: 'Disconnect wallet' }).click();
  const walletDialog = page.getByRole('dialog', { name: 'Disconnect wallet?' });
  await walletDialog.waitFor();
  assert.equal(
    await walletDialog.evaluate((el) => el.contains(document.activeElement) && document.activeElement?.textContent?.trim()),
    'Cancel',
    'Initial focus must be on Cancel'
  );

  // Cancel performs no mutation
  await walletDialog.getByRole('button', { name: 'Cancel' }).click();
  await walletDialog.waitFor({ state: 'hidden' });
  assert.equal(requests.profileUpdates.filter((p) => 'primary_wallet_address' in p).length, 0);

  // Escape dismissal performs no mutation
  await page.getByRole('button', { name: 'Disconnect wallet' }).click();
  await walletDialog.waitFor();
  await page.keyboard.press('Escape');
  await walletDialog.waitFor({ state: 'hidden' });
  assert.equal(requests.profileUpdates.filter((p) => 'primary_wallet_address' in p).length, 0);

  // Topbar menu disconnect also requires confirmation and Cancel performs no mutation
  await page.getByRole('button', { name: /Wallet 0x/i }).click();
  await page.getByRole('menuitem', { name: 'Disconnect wallet' }).click();
  await walletDialog.waitFor();
  await walletDialog.getByRole('button', { name: 'Cancel' }).click();
  await walletDialog.waitFor({ state: 'hidden' });
  assert.equal(requests.profileUpdates.filter((p) => 'primary_wallet_address' in p).length, 0);

  // Failed disconnect keeps dialog open and shows error
  failNextDisconnect = true;
  await page.getByRole('button', { name: 'Disconnect wallet' }).click();
  await walletDialog.waitFor();
  await walletDialog.getByRole('button', { name: 'Disconnect wallet' }).click();
  await walletDialog.getByRole('alert').getByText('Mock disconnect failure').waitFor();
  assert.equal(requests.profileUpdates.filter((p) => 'primary_wallet_address' in p).length, 1);

  // Confirmed disconnect succeeds and clears saved wallet link
  await walletDialog.getByRole('button', { name: 'Disconnect wallet' }).click();
  await walletDialog.waitFor({ state: 'hidden' });
  assert.equal(savedWalletAddress, null);
  assert.ok(requests.vaultWalletUpdates.some((p) => p.owner_wallet_address === null));

  // 3. Beneficiary removal confirmation
  await page.goto('/beneficiaries', { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { name: 'Meera Mehta' }).waitFor();

  await page.getByRole('button', { name: 'Remove' }).click();
  const removeDialog = page.getByRole('dialog', { name: 'Remove beneficiary?' });
  await removeDialog.waitFor();
  assert.equal(
    await removeDialog.evaluate((el) => el.contains(document.activeElement) && document.activeElement?.textContent?.trim()),
    'Cancel',
    'Initial focus must be on Cancel'
  );
  assert.match(await removeDialog.innerText(), /Meera Mehta/);
  assert.match(await removeDialog.innerText(), /on-chain transaction is required/i);

  // Cancel performs no deletion
  await removeDialog.getByRole('button', { name: 'Cancel' }).click();
  await removeDialog.waitFor({ state: 'hidden' });
  assert.equal(requests.beneficiaryDeletes, 0);
  await page.getByRole('heading', { name: 'Meera Mehta' }).waitFor();

  // Escape performs no deletion
  await page.getByRole('button', { name: 'Remove' }).click();
  await removeDialog.waitFor();
  await page.keyboard.press('Escape');
  await removeDialog.waitFor({ state: 'hidden' });
  assert.equal(requests.beneficiaryDeletes, 0);

  // Failed deletion keeps dialog open, shows error, and keeps beneficiary visible
  failNextBeneficiaryDelete = true;
  await page.getByRole('button', { name: 'Remove' }).click();
  await removeDialog.waitFor();
  await removeDialog.getByRole('button', { name: 'Remove beneficiary' }).click();
  await removeDialog.getByRole('alert').getByText('Mock beneficiary delete failure').waitFor();
  assert.equal(requests.beneficiaryDeletes, 1);
  assert.equal(await page.getByRole('heading', { name: 'Meera Mehta' }).count(), 1);

  // Confirmed deletion succeeds and updates displayed state
  await removeDialog.getByRole('button', { name: 'Remove beneficiary' }).click();
  await removeDialog.waitFor({ state: 'hidden' });
  assert.equal(requests.beneficiaryDeletes, 2);
  await page.getByRole('heading', { name: 'Invite your beneficiary' }).waitFor();
  assert.deepEqual(pageErrors, []);
});
