import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { getAddress, id, keccak256, toUtf8Bytes } from 'ethers';
import { createHardhatRuntimeEnvironment } from 'hardhat/hre';
import { chromium } from 'playwright';
import { createServer as createViteServer } from 'vite';
import hardhatConfig from '../../blockchain/hardhat.config.ts';
import { createReleaseHttpHandler } from '../../backend/src/httpHandler.ts';
import { generateReleaseKeyFile, loadReleaseKeyFromFile } from '../../backend/src/keyStore.ts';
import { createReleaseService } from '../../backend/src/releaseService.ts';
import { LocalReleaseStore } from '../../backend/src/releaseStore.ts';
import { canonicalEnvelopeHash, ownerReleaseAuthorizationPayload } from '../../shared/releaseContract.mts';
import { AEVUM_VAULT_DEFAULT_ADDRESS } from '../src/contracts/aevumVault.ts';
import { createOwnerKey, encryptAsset, importBeneficiaryPublicKey, importReleasePublicKey } from '../src/crypto/index.ts';
import { sealBeneficiaryDekForRelease } from '../src/crypto/releaseEnvelope.ts';
import { serializeAssetEncryption, serializeBeneficiaryKey, serializeOwnerKeyRecord } from '../src/persistence/cryptoPersistence.ts';
import { createBeneficiaryRegistration, registrationDigest } from '../src/services/beneficiaryRegistration.ts';
import { createEnrollmentInvitation, currentUnixTime } from '../src/services/enrollmentInvitation.ts';
import { createEnrollmentRecoveryKit, verifyEnrollmentRecoveryKit } from '../src/services/enrollmentRecoveryKit.ts';

const DAY = 24 * 60 * 60;
const INTERVAL = 180 * DAY;
const GRACE = 30 * DAY;

test('Inheritance page enforces verified account link, hides private/draft files, gates downloads until release, and clears state on account switch', { timeout: 120_000 }, async (t) => {
  const configDir = path.dirname(fileURLToPath(new URL('../../blockchain/hardhat.config.ts', import.meta.url)));
  const hre = await createHardhatRuntimeEnvironment(hardhatConfig, {
    config: path.join(configDir, 'hardhat.config.ts'),
  });
  const connection = await hre.network.create();
  t.after(() => connection.close());

  const { ethers } = connection;
  const [ownerSigner, beneficiarySigner, emptyOwnerSigner, strangerSigner] = await ethers.getSigners();
  const artifact = JSON.parse(
    readFileSync(path.join(configDir, 'artifacts', 'contracts', 'AevumVault.sol', 'AevumVault.json'), 'utf8')
  );
  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, ownerSigner);
  const contract = await factory.deploy();
  await contract.waitForDeployment();
  const contractAddress = await contract.getAddress();
  assert.equal(contractAddress, AEVUM_VAULT_DEFAULT_ADDRESS);

  const ownerUser = { id: crypto.randomUUID(), email: 'owner@example.invalid', fullName: 'Asha Mehta' };
  const emptyOwnerUser = { id: crypto.randomUUID(), email: 'empty-owner@example.invalid', fullName: 'Rohan Rao' };
  const beneficiaryUser = { id: crypto.randomUUID(), email: 'beneficiary@example.invalid', fullName: 'Meera Mehta' };
  const strangerUser = { id: crypto.randomUUID(), email: 'stranger@example.invalid', fullName: 'Unrelated User' };
  const usersByEmail = new Map([
    [ownerUser.email, ownerUser],
    [emptyOwnerUser.email, emptyOwnerUser],
    [beneficiaryUser.email, beneficiaryUser],
    [strangerUser.email, strangerUser],
  ]);

  const ownerVaultId = crypto.randomUUID();
  const ownerOnChainVaultId = ethers.id(ownerVaultId);
  const ownerBenId = crypto.randomUUID();
  const ownerGen = crypto.randomUUID();

  const emptyOwnerVaultId = crypto.randomUUID();
  const emptyOwnerOnChainId = ethers.id(emptyOwnerVaultId);
  const emptyOwnerBenId = crypto.randomUUID();
  const emptyOwnerGen = crypto.randomUUID();

  await (await contract.connect(ownerSigner).registerVault(ownerOnChainVaultId, beneficiarySigner.address, INTERVAL, GRACE)).wait();
  await (await contract.connect(emptyOwnerSigner).registerVault(emptyOwnerOnChainId, beneficiarySigner.address, INTERVAL, GRACE)).wait();

  const checkpoint = await connection.provider.request({ method: 'eth_getBlockByNumber', params: ['latest', false] });
  const now = currentUnixTime();
  const signWith = (signer) => ({ domain, types: { EIP712Domain, ...types }, message }) =>
    signer.signTypedData(domain, types, message);

  const kitPassphrase = 'synthetic inheritance browser phrase';
  const invitation1 = await createEnrollmentInvitation(
    { chainId: 31337, contractAddress, vaultId: ownerOnChainVaultId, owner: getAddress(ownerSigner.address), beneficiary: getAddress(beneficiarySigner.address) },
    signWith(ownerSigner),
    now,
    { enrollmentGeneration: ownerGen, designationBlock: Number(checkpoint.number), designationBlockHash: checkpoint.hash.toLowerCase() }
  );
  const kit1 = await createEnrollmentRecoveryKit(invitation1, kitPassphrase, signWith(beneficiarySigner));
  const verifiedKit1 = await verifyEnrollmentRecoveryKit(JSON.stringify(kit1), kitPassphrase, invitation1);
  const reg1 = await createBeneficiaryRegistration(invitation1, verifiedKit1, signWith(beneficiarySigner), now);

  const invitation2 = await createEnrollmentInvitation(
    { chainId: 31337, contractAddress, vaultId: emptyOwnerOnChainId, owner: getAddress(emptyOwnerSigner.address), beneficiary: getAddress(beneficiarySigner.address) },
    signWith(emptyOwnerSigner),
    now,
    { enrollmentGeneration: emptyOwnerGen, designationBlock: Number(checkpoint.number), designationBlockHash: checkpoint.hash.toLowerCase() }
  );
  const kit2 = await createEnrollmentRecoveryKit(invitation2, kitPassphrase, signWith(beneficiarySigner));
  const verifiedKit2 = await verifyEnrollmentRecoveryKit(JSON.stringify(kit2), kitPassphrase, invitation2);
  const reg2 = await createBeneficiaryRegistration(invitation2, verifiedKit2, signWith(beneficiarySigner), now);

  const tempDir = mkdtempSync(path.join(tmpdir(), 'aevum-62-e2e-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const keyFile = path.join(tempDir, 'release-key.pem');
  const storeFile = path.join(tempDir, 'release-store.json');
  await generateReleaseKeyFile(keyFile, 'local-demo-v1');
  const keyMaterial = await loadReleaseKeyFromFile(keyFile, 'local-demo-v1');
  const store = new LocalReleaseStore(storeFile);
  const releaseService = createReleaseService({
    keyMaterial,
    store,
    rpc: connection.provider,
    chainId: 31337,
    contractAddress,
    confirmationsRequired: 3,
    now: () => Math.floor(Date.now() / 1000),
  });

  const frontendOrigin = 'http://127.0.0.1:5281';
  const releaseServer = createServer(createReleaseHttpHandler(releaseService, [frontendOrigin]));
  await new Promise((resolve) => releaseServer.listen(0, '127.0.0.1', resolve));
  t.after(() => releaseServer.close());
  const releaseUrl = `http://127.0.0.1:${releaseServer.address().port}`;

  // Prepare Owner 1 encrypted assets (1 shared+synced file, 1 shared+unsynced instruction, 1 private, 1 draft)
  const { record: ownerRecord, kek: ownerKek } = await createOwnerKey('owner one synthetic passphrase');
  const ownerCols = serializeOwnerKeyRecord(ownerRecord, new Date(now * 1000).toISOString());
  const sharedFileBytes = Buffer.from('Inheritance released file exact bytes check!', 'utf8');
  const sharedFileId = crypto.randomUUID();
  const sharedPendingId = crypto.randomUUID();
  const privateAssetId = crypto.randomUUID();
  const draftAssetId = crypto.randomUUID();
  const emptyOwnerPrivateId = crypto.randomUUID();

  const encSharedFile = await encryptAsset(ownerKek, { vaultId: ownerVaultId, assetId: sharedFileId }, {
    metadata: {
      title: 'Released Bank Letter',
      description: 'Decrypted after finalized recovery',
      note: 'Branch safe deposit box #42',
      file: { name: 'bank-letter.txt', mimeType: 'text/plain', size: `${sharedFileBytes.byteLength} B` },
    },
    file: sharedFileBytes,
  });
  const sharedFileCid = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi';
  const ipfsObjects = new Map([[sharedFileCid, Buffer.from(encSharedFile.file.ciphertext)]]);

  const encPendingInst = await encryptAsset(ownerKek, { vaultId: ownerVaultId, assetId: sharedPendingId }, {
    metadata: { title: 'Unsynced Secret Title', description: 'Still pending release', note: 'Pending note', file: null },
  });
  const encPrivate = await encryptAsset(ownerKek, { vaultId: ownerVaultId, assetId: privateAssetId }, {
    metadata: { title: 'Private Tax Return', description: 'Never shared', note: 'Private note', file: null },
  });
  const encDraft = await encryptAsset(ownerKek, { vaultId: ownerVaultId, assetId: draftAssetId }, {
    metadata: { title: 'Draft Will', description: 'Never shared while draft', note: 'Draft note', file: null },
  });

  // Seal sharedFileId in release service
  const benPub1 = await importBeneficiaryPublicKey(reg1.publicEncryptionKey);
  const relPub = await importReleasePublicKey(keyMaterial.publicKeySpki, keyMaterial.releaseKeyFingerprint);
  const ctx = {
    chainId: 31337,
    contractAddress,
    onChainVaultId: ownerOnChainVaultId,
    vaultId: ownerVaultId,
    assetId: sharedFileId,
    owner: getAddress(ownerSigner.address),
    beneficiary: getAddress(beneficiarySigner.address),
    publicKeyFingerprint: reg1.publicKeyFingerprint,
    enrollmentGeneration: ownerGen,
    registrationDigest: registrationDigest(reg1),
    releaseKeyId: keyMaterial.releaseKeyId,
    releaseKeyFingerprint: keyMaterial.releaseKeyFingerprint,
  };
  const { sealedEnvelope, envelopeHash } = await sealBeneficiaryDekForRelease(
    ownerKek,
    { vaultId: ownerVaultId, assetId: sharedFileId },
    { metadata: encSharedFile.metadata, envelope: encSharedFile.envelope },
    benPub1,
    relPub,
    ctx
  );
  const authPayload = ownerReleaseAuthorizationPayload({
    version: 1,
    purpose: 'beneficiary-release-envelope',
    ...ctx,
    envelopeHash,
    issuedAt: now,
  });
  const authSig = await signWith(ownerSigner)(authPayload);
  await releaseService.registerReleaseEnvelope({
    sealedEnvelope,
    ownerAuthorization: { version: 1, purpose: 'beneficiary-release-envelope', ...ctx, envelopeHash, issuedAt: now, signature: authSig },
    registrationProof: reg1,
    isShared: true,
    isDraft: false,
    assetDescriptor: {
      category: 'Financial & Investment Records',
      storageStatus: 'encrypted_ipfs',
      encryptedMetadata: encSharedFile.metadata,
      ipfsCid: sharedFileCid,
      encryptionIv: encSharedFile.file.iv,
      fileSizeBytes: sharedFileBytes.byteLength,
    },
  });

  // Database state enforced inside mock Supabase RPCs & RLS
  const vaultsTable = [
    { id: ownerVaultId, owner_id: ownerUser.id, owner_wallet_address: ownerSigner.address.toLowerCase(), on_chain_vault_id: ownerOnChainVaultId, chain_id: 31337, contract_address: contractAddress.toLowerCase(), ...ownerCols },
    { id: emptyOwnerVaultId, owner_id: emptyOwnerUser.id, owner_wallet_address: emptyOwnerSigner.address.toLowerCase(), on_chain_vault_id: emptyOwnerOnChainId, chain_id: 31337, contract_address: contractAddress.toLowerCase() },
  ];
  const benRows = [
    { id: ownerBenId, vault_id: ownerVaultId, owner_id: ownerUser.id, wallet_address: beneficiarySigner.address.toLowerCase(), enrollment_generation: ownerGen, registration_proof: reg1, public_key_fingerprint: reg1.publicKeyFingerprint, encryption_key_version: 1, encryption_key_registered_at: new Date().toISOString(), ...(await serializeBeneficiaryKey(benPub1, beneficiarySigner.address, new Date().toISOString())) },
    { id: emptyOwnerBenId, vault_id: emptyOwnerVaultId, owner_id: emptyOwnerUser.id, wallet_address: beneficiarySigner.address.toLowerCase(), enrollment_generation: emptyOwnerGen, registration_proof: reg2, public_key_fingerprint: reg2.publicKeyFingerprint, encryption_key_version: 1, encryption_key_registered_at: new Date().toISOString(), ...(await serializeBeneficiaryKey(await importBeneficiaryPublicKey(reg2.publicEncryptionKey), beneficiarySigner.address, new Date().toISOString())) },
  ];
  const assetsTable = [
    { id: sharedFileId, vault_id: ownerVaultId, owner_id: ownerUser.id, category: 'Financial & Investment Records', beneficiary_label: 'Emergency Bank Letter', share_with_beneficiary: true, is_draft: false, recovery_status: 'secured', updated_at: new Date().toISOString(), ...serializeAssetEncryption(encSharedFile, { shareWithBeneficiary: true, ipfsCid: sharedFileCid }) },
    { id: sharedPendingId, vault_id: ownerVaultId, owner_id: ownerUser.id, category: 'Private Files & Instructions', beneficiary_label: null, share_with_beneficiary: true, is_draft: false, recovery_status: 'secured', updated_at: new Date().toISOString(), ...serializeAssetEncryption(encPendingInst, { shareWithBeneficiary: true }) },
    { id: privateAssetId, vault_id: ownerVaultId, owner_id: ownerUser.id, category: 'Financial & Investment Records', beneficiary_label: 'Private Tax Return', share_with_beneficiary: false, is_draft: false, recovery_status: 'secured', updated_at: new Date().toISOString(), ...serializeAssetEncryption(encPrivate, { shareWithBeneficiary: false }) },
    { id: draftAssetId, vault_id: ownerVaultId, owner_id: ownerUser.id, category: 'Private Files & Instructions', beneficiary_label: 'Draft Will', share_with_beneficiary: true, is_draft: true, recovery_status: 'draft', updated_at: new Date().toISOString(), ...serializeAssetEncryption(encDraft, { shareWithBeneficiary: true }) },
    { id: emptyOwnerPrivateId, vault_id: emptyOwnerVaultId, owner_id: emptyOwnerUser.id, title: 'Empty Owner Private Note', category: 'Personal Memories & Messages', share_with_beneficiary: false, is_draft: false, recovery_status: 'secured', encryption_version: null, encrypted_metadata: null, updated_at: new Date().toISOString() },
  ];
  const syncedReleaseAssetIds = new Set([sharedFileId]);
  const accountLinks = [];
  const issuedChallenges = new Map();
  let challengeSeq = 0;
  const profileWallets = new Map();
  const inheritanceRpcResponses = [];

  const server = await createViteServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    envFile: false,
    logLevel: 'error',
    cacheDir: 'node_modules/.vite-inheritance-e2e',
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://synthetic.invalid'),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('sb_publishable_synthetic'),
      'import.meta.env.VITE_PINATA_GATEWAY': JSON.stringify('https://gateway.synthetic.invalid'),
      'import.meta.env.VITE_RELEASE_SERVICE_URL': JSON.stringify(releaseUrl),
    },
    server: { host: '127.0.0.1', port: 5281, hmr: false, watch: null },
  });
  await server.listen();
  t.after(() => server.close());

  const channel = existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe')
    ? 'chrome'
    : existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    ? 'msedge'
    : undefined;
  const browser = await chromium.launch({
    channel,
    headless: true,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  t.after(() => browser.close());

  const context = await browser.newContext({ acceptDownloads: true });
  let currentWalletSigner = strangerSigner;
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === frontendOrigin || url.origin === releaseUrl) return route.continue();
    if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') return route.abort();
    if (url.hostname === 'gateway.synthetic.invalid') {
      const cid = url.pathname.split('/ipfs/')[1];
      const bytes = ipfsObjects.get(cid);
      return bytes ? route.fulfill({ status: 200, body: bytes }) : route.fulfill({ status: 404 });
    }
    if (request.method() === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: {
          'access-control-allow-origin': frontendOrigin,
          'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? '*',
          'access-control-allow-methods': 'GET, POST, PATCH, DELETE',
        },
      });
    }

    const respond = (json, status = 200) => route.fulfill({ status, json });
    const authHeader = request.headers().authorization ?? '';
    const tokenUserId = authHeader.replace(/^Bearer token-/, '');
    const single = request.headers().accept?.includes('vnd.pgrst.object+json');

    if (url.pathname === '/auth/v1/token') {
      const { email } = request.postDataJSON();
      const user = usersByEmail.get(email);
      return respond({
        access_token: `token-${user.id}`,
        refresh_token: `refresh-${user.id}`,
        expires_in: 3600,
        token_type: 'bearer',
        user: { id: user.id, email: user.email, user_metadata: { full_name: user.fullName } },
      });
    }
    if (url.pathname === '/auth/v1/logout') return respond({});
    if (url.pathname === '/auth/v1/user') {
      const user = [...usersByEmail.values()].find((u) => u.id === tokenUserId);
      return respond({ id: user.id, email: user.email, user_metadata: { full_name: user.fullName } });
    }
    if (url.pathname.endsWith('/profiles')) {
      if (request.method() === 'PATCH') {
        profileWallets.set(tokenUserId, request.postDataJSON().primary_wallet_address);
        return respond({ id: tokenUserId });
      }
      const p = { id: tokenUserId, primary_wallet_address: profileWallets.get(tokenUserId) ?? null };
      return respond(single ? p : [p]);
    }
    if (url.pathname.endsWith('/vaults')) {
      const rows = vaultsTable.filter((v) => v.owner_id === tokenUserId);
      return respond(single ? rows[0] ?? null : rows);
    }
    if (url.pathname.endsWith('/vault_beneficiaries')) {
      const rows = benRows.filter((b) => b.owner_id === tokenUserId);
      return respond(single ? rows[0] ?? null : rows);
    }
    if (url.pathname.endsWith('/assets')) {
      const rows = assetsTable.filter((a) => a.owner_id === tokenUserId);
      return respond(single ? rows[0] ?? null : rows);
    }
    if (url.pathname.endsWith('/functions/v1/beneficiary-account-link')) {
      const body = request.postDataJSON();
      if (body?.action === 'challenge') {
        const savedWallet = profileWallets.get(tokenUserId);
        if (!savedWallet) {
          return respond({ error: { code: 'wallet_not_verified' } }, 403);
        }
        if (savedWallet.toLowerCase() !== String(body.beneficiaryWallet ?? '').toLowerCase()) {
          return respond({ error: { code: 'wallet_mismatch' } }, 403);
        }
        const issuedAt = Math.floor(Date.now() / 1000);
        const nonce = '0x' + (++challengeSeq).toString(16).padStart(64, '0');
        const challenge = {
          version: 1,
          purpose: 'beneficiary-account-link',
          chainId: body.chainId,
          userId: tokenUserId,
          beneficiary: savedWallet.toLowerCase(),
          nonce,
          issuedAt,
          expiresAt: issuedAt + 300,
        };
        issuedChallenges.set(`${tokenUserId}:${nonce}`, { ...challenge, consumed: false });
        return respond(challenge);
      }

      const { walletProof } = body ?? {};
      if (!walletProof || walletProof.userId !== tokenUserId) {
        return respond({ error: { code: 'wallet_proof_verification_failed' } }, 403);
      }
      const key = `${tokenUserId}:${walletProof.nonce}`;
      const ch = issuedChallenges.get(key);
      if (!ch || ch.beneficiary !== walletProof.beneficiary.toLowerCase() || ch.chainId !== walletProof.chainId) {
        return respond({ error: { code: 'challenge_invalid_or_expired' } }, 403);
      }
      if (ch.consumed) {
        return respond({ error: { code: 'nonce_reused' } }, 409);
      }
      ch.consumed = true;

      const wallet = walletProof.beneficiary.toLowerCase();
      let linked = 0;
      for (const vb of benRows) {
        if (vb.wallet_address?.toLowerCase() === wallet && vb.registration_proof && vb.owner_id !== tokenUserId) {
          if (!accountLinks.some((l) => l.vault_beneficiary_id === vb.id && l.beneficiary_user_id === tokenUserId)) {
            accountLinks.push({
              id: crypto.randomUUID(),
              beneficiary_user_id: tokenUserId,
              vault_beneficiary_id: vb.id,
              vault_id: vb.vault_id,
              owner_id: vb.owner_id,
              enrollment_generation: vb.enrollment_generation,
              beneficiary_wallet: wallet,
              wallet_proof: walletProof,
              linked_at: new Date().toISOString(),
            });
          }
          linked++;
        }
      }
      return respond({
        linkedCount: linked,
        verifiedAt: new Date().toISOString(),
        beneficiary: wallet,
      });
    }
    if (url.pathname.endsWith('/rpc/get_beneficiary_inheritance')) {
      const out = accountLinks
        .filter((l) => l.beneficiary_user_id === tokenUserId)
        .map((l) => {
          const vb = benRows.find((b) => b.id === l.vault_beneficiary_id);
          const v = vaultsTable.find((vt) => vt.id === l.vault_id);
          const owner = [...usersByEmail.values()].find((u) => u.id === l.owner_id);
          const shared = assetsTable
            .filter((a) => a.vault_id === l.vault_id && a.share_with_beneficiary === true && a.is_draft === false)
            .map((a) => ({
              assetId: a.id,
              displayLabel: a.beneficiary_label?.trim() || (a.encryption_version === null ? a.title : a.category),
              category: a.category,
              storageStatus: a.storage_status ?? null,
              encryptionVersion: a.encryption_version ?? null,
              releaseSynced: syncedReleaseAssetIds.has(a.id),
              updatedAt: a.updated_at,
            }));
          return {
            linkId: l.id,
            linkedAt: l.linked_at,
            ownerId: l.owner_id,
            ownerDisplayName: owner.fullName,
            ownerWallet: v.owner_wallet_address,
            vaultId: v.id,
            onChainVaultId: v.on_chain_vault_id,
            chainId: v.chain_id,
            contractAddress: v.contract_address,
            beneficiaryId: vb.id,
            beneficiaryWallet: l.beneficiary_wallet,
            enrollmentGeneration: l.enrollment_generation,
            publicKeyFingerprint: vb.public_key_fingerprint,
            registrationProof: vb.registration_proof,
            walletProof: l.wallet_proof,
            assets: shared,
          };
        });
      inheritanceRpcResponses.push({ userId: tokenUserId, payload: out });
      return respond(out);
    }
    return respond([]);
  });

  await context.exposeBinding('walletRpc', async (_, method, params) => {
    if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [currentWalletSigner.address];
    if (method === 'personal_sign') {
      const msgHex = params[0];
      const msg = msgHex.startsWith('0x') ? Buffer.from(msgHex.slice(2), 'hex').toString('utf8') : msgHex;
      return currentWalletSigner.signMessage(msg);
    }
    if (method === 'eth_signTypedData_v4') {
      const payload = JSON.parse(params[1]);
      const { EIP712Domain, ...types } = payload.types;
      return currentWalletSigner.signTypedData(payload.domain, types, payload.message);
    }
    if (method === 'eth_sendTransaction') {
      const tx = await currentWalletSigner.sendTransaction({ to: params[0].to, data: params[0].data });
      return tx.hash;
    }
    return connection.provider.request({ method, params });
  });

  await context.addInitScript(() => {
    const listeners = new Map();
    window.ethereum = {
      isMetaMask: true,
      request: async ({ method, params }) => {
        if (method === 'eth_chainId') return '0x7a69';
        return window.walletRpc(method, params);
      },
      on(event, fn) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(fn);
      },
      removeListener(event, fn) {
        listeners.get(event)?.delete(fn);
      },
      emit(event, val) {
        for (const fn of listeners.get(event) ?? []) fn(val);
      },
    };
  });

  const page = await context.newPage();

  async function signInAs(user, signer) {
    currentWalletSigner = signer;
    await page.goto(`${frontendOrigin}/login`);
    await page.locator('#login-email').fill(user.email);
    await page.locator('#login-password').fill('synthetic-only');
    await page.locator('button[type=submit]').click();
    await page.waitForURL(`${frontendOrigin}/`);
  }

  async function logOut() {
    await page.getByRole('button', { name: /Account|Asha|Meera|Unrelated/i }).click();
    await page.getByRole('menuitem', { name: 'Log out', exact: true }).click();
    await page.waitForURL('**/login');
  }

  // 1. Unrelated account sees empty state and cannot link
  await signInAs(strangerUser, strangerSigner);
  await page.getByRole('link', { name: 'Inheritance', exact: true }).first().click();
  await page.waitForURL('**/inheritance');
  await page.getByText('No inheritance linked to this account').waitFor();
  await page.getByRole('button', { name: 'Connect & Verify Wallet', exact: true }).click();
  await page.getByRole('button', { name: 'Link inheritance', exact: true }).click();
  await page.getByText('No confirmed beneficiary registrations match this verified wallet yet.').waitFor();
  await page.getByText('No inheritance linked to this account').waitFor();
  await logOut();

  // 2. Registered beneficiary links via verified wallet ownership + confirmed registration
  await signInAs(beneficiaryUser, beneficiarySigner);
  await page.getByRole('link', { name: 'Inheritance', exact: true }).first().click();
  await page.waitForURL('**/inheritance');
  await page.getByText('No inheritance linked to this account').waitFor();
  await page.getByRole('button', { name: 'Connect & Verify Wallet', exact: true }).click();
  await page.getByRole('button', { name: 'Link inheritance', exact: true }).click();

  await page.getByText('Asha Mehta').waitFor();
  await page.getByText('Emergency Bank Letter').waitFor();
  await page.getByText('Private Files & Instructions').waitFor();
  await page.getByText('Rohan Rao').waitFor();
  await page.getByText('This owner hasn’t shared any files with you yet.').waitFor();

  // Private & draft records never reach the browser or DOM
  const serializedPayloads = JSON.stringify(inheritanceRpcResponses.filter((r) => r.userId === beneficiaryUser.id));
  assert.equal(serializedPayloads.includes(privateAssetId), false);
  assert.equal(serializedPayloads.includes(draftAssetId), false);
  assert.equal(serializedPayloads.includes(emptyOwnerPrivateId), false);
  assert.equal(serializedPayloads.includes('Private Tax Return'), false);
  assert.equal(serializedPayloads.includes('Draft Will'), false);
  assert.equal(serializedPayloads.includes(sharedFileCid), false);
  assert.equal(await page.getByText('Private Tax Return').count(), 0);
  assert.equal(await page.getByText('Draft Will').count(), 0);

  // Release is incomplete -> Locked and no download button
  const ashaList = page.locator('section', { hasText: 'Asha Mehta' }).locator('li');
  assert.equal(await ashaList.getByText('Locked', { exact: true }).count(), 2);
  assert.equal(await page.getByRole('button', { name: 'Download', exact: true }).count(), 0);

  // 3. Switch accounts -> previous account's inheritance data clears immediately
  await logOut();
  await signInAs(strangerUser, strangerSigner);
  await page.getByRole('link', { name: 'Inheritance', exact: true }).first().click();
  await page.waitForURL('**/inheritance');
  await page.getByText('No inheritance linked to this account').waitFor();
  assert.equal(await page.getByText('Asha Mehta').count(), 0);
  assert.equal(await page.getByText('Emergency Bank Letter').count(), 0);
  await logOut();

  // 4. Owner account sees My Vault (not Inheritance of someone else)
  await signInAs(ownerUser, ownerSigner);
  await page.getByRole('link', { name: 'Inheritance', exact: true }).first().click();
  await page.waitForURL('**/inheritance');
  await page.getByText('No inheritance linked to this account').waitFor();
  await logOut();

  // 5. Finalize on-chain recovery for Owner 1 and unlock & download via existing release mechanism
  await signInAs(beneficiaryUser, beneficiarySigner);
  await page.getByRole('link', { name: 'Inheritance', exact: true }).first().click();
  await page.waitForURL('**/inheritance');
  await page.getByText('Emergency Bank Letter').waitFor();

  await connection.provider.request({ method: 'evm_increaseTime', params: [INTERVAL + GRACE + 10] });
  await connection.provider.request({ method: 'evm_mine', params: [] });

  const ownerSection = page.locator('section', { hasText: 'Asha Mehta' });
  await ownerSection.getByRole('button', { name: 'Check release status', exact: true }).click();
  await ownerSection.getByText('Recovery eligible', { exact: true }).waitFor();
  await ownerSection.getByRole('button', { name: 'Initiate recovery', exact: true }).click();
  await ownerSection.getByText('Awaiting confirmations (1/3)', { exact: true }).waitFor();

  // Mine required confirmation blocks
  for (let i = 0; i < 3; i++) {
    await connection.provider.request({ method: 'evm_mine', params: [] });
  }
  await ownerSection.getByRole('button', { name: 'Check release status', exact: true }).click();
  await ownerSection.getByText('Release ready', { exact: true }).waitFor();

  // Before unlocking kit, files are still Locked
  assert.equal(await ownerSection.getByRole('button', { name: 'Download', exact: true }).count(), 0);

  const kitPath = path.join(tempDir, 'kit1.json');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(kitPath, JSON.stringify(kit1), 'utf8');
  await ownerSection.locator('input[name="kit"]').setInputFiles(kitPath);
  await ownerSection.locator('input[name="passphrase"]').fill(kitPassphrase);
  await ownerSection.getByRole('button', { name: 'Unlock and release files', exact: true }).click();

  await ownerSection.getByText('Unlocked', { exact: true }).waitFor();
  // Unsynced instruction stays Locked
  await ownerSection.getByText('Locked', { exact: true }).waitFor();
  assert.equal(await ownerSection.getByRole('button', { name: 'Download', exact: true }).count(), 1);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    ownerSection.getByRole('button', { name: 'Download', exact: true }).click(),
  ]);
  const downloadedPath = await download.path();
  assert.equal(readFileSync(downloadedPath, 'utf8'), sharedFileBytes.toString('utf8'));
});
