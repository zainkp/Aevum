import { Interface, toQuantity } from 'ethers';
import { AEVUM_VAULT_ABI } from './src/contracts/aevumVault';
import { supabase } from './src/lib/supabase';
import { verifySignedRegistration } from './src/services/beneficiaryRegistration';
import { deriveOnChainVaultId, fetchOnChainVaultSnapshot } from './src/services/contractService';
import { approvedDeployment, currentUnixTime, enrollmentAddress, validEnrollmentGeneration } from './src/services/enrollmentInvitation';
import { readEnrollmentVault, requireUnchangedDesignation } from './src/services/enrollmentWallet';
import { getInjectedProvider } from './src/services/injectedWallet';
import { readRegistrationState, requireRegistrationContext, verifyStoredRegistration } from './src/services/registrationPersistence';
import { fetchSavedWalletAddress, getPassiveWalletState } from './src/services/walletService';

const button = document.querySelector<HTMLButtonElement>('#probe')!;
const result = document.querySelector<HTMLPreElement>('#result')!;
const enabled = import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const vaultInterface = new Interface(AEVUM_VAULT_ABI);

const report = (details: Record<string, unknown>) => {
  result.textContent = JSON.stringify(details, null, 2);
};

button.disabled = !enabled;
button.addEventListener('click', async () => {
  if (!enabled || button.disabled) return;
  button.disabled = true;

  const summary: Record<string, unknown> = {
    failureCategory: 'checking',
    databaseRecord: {},
    walletIdentity: {},
    signatureVerification: {},
    fingerprint: {},
    enrollmentGeneration: {},
    timestampValidation: {},
    liveChainState: {},
  };
  report(summary);

  const finish = (category: string) => {
    summary.failureCategory = category;
    report(summary);
    button.disabled = false;
  };

  try {
    if (!supabase) return finish('supabase-not-configured');
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || !auth.user || auth.user.is_anonymous) {
      return finish('owner-session-required');
    }
    const ownerId = auth.user.id;

    const { data: vaultRow, error: vaultError } = await supabase
      .from('vaults')
      .select('id,on_chain_vault_id,chain_id,contract_address,owner_wallet_address')
      .eq('owner_id', ownerId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (vaultError || !vaultRow) return finish('vault-record-unavailable');

    const { data: benRow, error: benError } = await supabase
      .from('vault_beneficiaries')
      .select('id,wallet_address,status,is_synced_on_chain')
      .eq('owner_id', ownerId)
      .eq('vault_id', vaultRow.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (benError || !benRow || !benRow.wallet_address) {
      return finish('beneficiary-record-unavailable');
    }

    const regRow = await readRegistrationState(
      supabase,
      {
        ownerId,
        vaultId: vaultRow.id,
        beneficiaryId: benRow.id,
        beneficiaryWallet: benRow.wallet_address,
      },
      AbortSignal.timeout(15_000),
    );

    if (!regRow) {
      summary.databaseRecord = { phase55BColumnsPresent: false };
      return finish('phase-55b-columns-missing');
    }

    const derivedOnChainVaultId = deriveOnChainVaultId(vaultRow.id);
    summary.databaseRecord = {
      phase55BColumnsPresent: true,
      beneficiaryStatusField: benRow.status ?? null,
      isSyncedOnChainFlag: Boolean(benRow.is_synced_on_chain),
      enrollmentGenerationValid: validEnrollmentGeneration(regRow.enrollment_generation),
      encryptionKeyVersionOk: regRow.encryption_key_version === 1,
      publicKeyPresent: Boolean(regRow.public_encryption_key),
      fingerprintPresent: Boolean(regRow.public_key_fingerprint),
      registrationProofPresent: regRow.registration_proof !== null,
      registeredAtPresent: Boolean(regRow.encryption_key_registered_at),
      vaultChainId: vaultRow.chain_id,
      onChainVaultIdMatchesDerived: vaultRow.on_chain_vault_id === derivedOnChainVaultId,
    };

    const provider = getInjectedProvider();
    const passive = await getPassiveWalletState();
    const savedOwnerWallet = await fetchSavedWalletAddress(ownerId).catch(() => null);
    let deploymentOk = false;
    let deployment: { chainId: number; contractAddress: string } | null = null;
    try {
      deployment = approvedDeployment(vaultRow.chain_id, vaultRow.contract_address);
      deploymentOk = true;
    } catch {
      deploymentOk = false;
    }

    summary.walletIdentity = {
      providerAvailable: Boolean(provider),
      connectedWalletMatchesSavedOwner: Boolean(
        passive.address && savedOwnerWallet &&
          passive.address.toLowerCase() === savedOwnerWallet.toLowerCase(),
      ),
      savedOwnerWalletPresent: Boolean(savedOwnerWallet),
      savedOwnerMatchesVaultOwnerWallet: Boolean(
        savedOwnerWallet && vaultRow.owner_wallet_address &&
          savedOwnerWallet.toLowerCase() === vaultRow.owner_wallet_address.toLowerCase(),
      ),
      activeChainMatchesVaultChain: passive.chainId !== null && passive.chainId === vaultRow.chain_id,
      approvedDeploymentOk: deploymentOk,
    };

    let parsedProof: Awaited<ReturnType<typeof verifySignedRegistration>> | null = null;
    try {
      parsedProof = await verifySignedRegistration(regRow.registration_proof);
      summary.signatureVerification = {
        ownerInvitationAndBeneficiaryRegistrationSignaturesValid: true,
      };
      summary.fingerprint = {
        spkiImportAndSha256RecomputeOk: true,
        matchesDbFingerprint: regRow.public_key_fingerprint === parsedProof.registration.publicKeyFingerprint,
        matchesDbPublicKey: regRow.public_encryption_key === parsedProof.registration.publicEncryptionKey,
      };
      summary.enrollmentGeneration = {
        matchesDbGeneration:
          parsedProof.registration.invitation.enrollmentGeneration === regRow.enrollment_generation,
      };
    } catch (err) {
      summary.signatureVerification = {
        ownerInvitationAndBeneficiaryRegistrationSignaturesValid: false,
        errorCategory: err instanceof Error ? err.message : 'signature-verification-failed',
      };
    }

    if (parsedProof) {
      const reg = parsedProof.registration;
      const registeredAt = Date.parse(regRow.encryption_key_registered_at ?? '') / 1000;
      const nowSec = currentUnixTime();
      summary.timestampValidation = {
        registeredAtParseable: Number.isFinite(registeredAt),
        registeredWithinRegistrationWindow:
          Number.isFinite(registeredAt) && registeredAt >= reg.issuedAt && registeredAt < reg.expiresAt,
        invitationWindowExpiredNow: nowSec >= reg.invitation.expiresAt,
        registrationWindowExpiredNow: nowSec >= reg.expiresAt,
      };
    }

    if (!provider || !savedOwnerWallet || !deployment) {
      return finish('wallet-or-deployment-precheck-failed');
    }

    const expectedVault = {
      ...deployment,
      vaultId: derivedOnChainVaultId,
      owner: enrollmentAddress(savedOwnerWallet),
      beneficiary: enrollmentAddress(benRow.wallet_address),
    };

    if (parsedProof) {
      try {
        requireRegistrationContext(parsedProof.registration, expectedVault, regRow.enrollment_generation);
      } catch (err) {
        return finish(`context-mismatch: ${err instanceof Error ? err.message : 'unknown'}`);
      }
    }

    try {
      await verifyStoredRegistration(regRow, expectedVault);
    } catch (err) {
      return finish(`stored-registration-invalid: ${err instanceof Error ? err.message : 'unknown'}`);
    }

    const snapshot = await fetchOnChainVaultSnapshot(derivedOnChainVaultId, deployment.chainId, provider)
      .catch(() => null);
    let latestBlockNum: number | null = null;
    let anchorBlockHashMatch: boolean | null = null;
    let beneficiaryUpdatedLogsFound: boolean | null = null;

    try {
      const latestBlock = await provider.request({ method: 'eth_getBlockByNumber', params: ['latest', false] }) as {
        number?: string;
      } | null;
      latestBlockNum = latestBlock?.number ? Number(latestBlock.number) : null;
      if (parsedProof && latestBlockNum !== null) {
        const anchorBlock = await provider.request({
          method: 'eth_getBlockByNumber',
          params: [toQuantity(parsedProof.registration.invitation.designationBlock), false],
        }) as { number?: string; hash?: string } | null;
        anchorBlockHashMatch = Boolean(
          anchorBlock?.hash &&
            anchorBlock.hash.toLowerCase() === parsedProof.registration.invitation.designationBlockHash.toLowerCase(),
        );
        if (anchorBlockHashMatch && latestBlockNum > parsedProof.registration.invitation.designationBlock) {
          const topics = vaultInterface.encodeFilterTopics('BeneficiaryUpdated', [derivedOnChainVaultId]);
          const logs = await provider.request({
            method: 'eth_getLogs',
            params: [{
              address: deployment.contractAddress,
              topics,
              fromBlock: toQuantity(parsedProof.registration.invitation.designationBlock + 1),
              toBlock: toQuantity(latestBlockNum),
            }],
          }).catch(() => null);
          beneficiaryUpdatedLogsFound = Array.isArray(logs) ? logs.length > 0 : null;
        }
      }
    } catch {
      // Handled via liveChainState booleans below.
    }

    summary.liveChainState = {
      vaultFoundOnChain: Boolean(snapshot),
      notRecovered: snapshot ? !snapshot.recovered && snapshot.status !== 'Recovered' : null,
      liveOwnerMatchesSavedOwner: snapshot ? snapshot.owner.toLowerCase() === expectedVault.owner.toLowerCase() : null,
      liveBeneficiaryMatchesSavedBeneficiary: snapshot
        ? snapshot.beneficiary.toLowerCase() === expectedVault.beneficiary.toLowerCase()
        : null,
      latestBlockNumber: latestBlockNum,
      designationBlockRecorded: parsedProof?.registration.invitation.designationBlock ?? null,
      designationBlockReachableAndHashMatches: anchorBlockHashMatch,
      beneficiaryUpdatedAfterDesignation: beneficiaryUpdatedLogsFound,
    };

    try {
      const live = await readEnrollmentVault(provider, expectedVault);
      if (live.owner !== expectedVault.owner) {
        return finish('live-owner-mismatch');
      }
    } catch (err) {
      return finish(`live-vault-check-failed: ${err instanceof Error ? err.message : 'unknown'}`);
    }

    if (parsedProof) {
      try {
        await requireUnchangedDesignation(provider, parsedProof.registration.invitation);
      } catch (err) {
        return finish(`designation-checkpoint-failed: ${err instanceof Error ? err.message : 'unknown'}`);
      }
    }

    return finish('all-checks-passed');
  } catch (err) {
    return finish(`unexpected-error: ${err instanceof Error ? err.message : 'unknown'}`);
  }
});
