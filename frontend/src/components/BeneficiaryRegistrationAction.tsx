import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useEnrollmentOperation } from '../context/useEnrollmentOperation';
import { supabase } from '../lib/supabase';
import { readRegistrationFile, requireCurrentRegistration, type BeneficiaryRegistration } from '../services/beneficiaryRegistration';
import { deriveOnChainVaultId } from '../services/contractService';
import { approvedDeployment, enrollmentAddress } from '../services/enrollmentInvitation';
import { readEnrollmentVault, requireEnrollmentWallet, requireUnchangedDesignation } from '../services/enrollmentWallet';
import {
  persistRegistration, readRegistrationState, requireRegistrationContext, verifyStoredRegistration,
  type BeneficiaryRegistrationScope,
} from '../services/registrationPersistence';
import { fetchSavedWalletAddress } from '../services/walletService';

const button = 'min-h-[44px] px-4 py-2 rounded-control border border-ink font-label text-label hover:bg-sunken focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60';

interface Props extends BeneficiaryRegistrationScope {
  chainId: number;
  contractAddress: string;
  onChainVaultId: string;
  savedAddress: string | null;
  connectedAddress: string | null;
  activeChainId: number | null;
  onRegistered: () => void;
}

export function BeneficiaryRegistrationAction({ ownerId, vaultId, beneficiaryId, beneficiaryWallet, chainId, contractAddress,
  onChainVaultId, savedAddress, connectedAddress, activeChainId, onRegistered }: Props) {
  const scope = useMemo(() => ({ ownerId, vaultId, beneficiaryId, beneficiaryWallet }), [ownerId, vaultId, beneficiaryId, beneficiaryWallet]);
  const [state, setState] = useState<'loading' | 'unavailable' | 'awaiting' | 'registered' | 'review'>('loading');
  const [candidate, setCandidate] = useState<BeneficiaryRegistration | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const onWalletChange = useCallback(() => {
    setCandidate(null);
    setBusy(false);
    setError('Wallet or network changed. Import the registration again.');
  }, []);
  const { begin, provider } = useEnrollmentOperation(onWalletChange);

  const vault = useMemo(() => {
    try {
      return { ...approvedDeployment(chainId, contractAddress), vaultId: deriveOnChainVaultId(vaultId),
        beneficiary: enrollmentAddress(beneficiaryWallet) };
    } catch {
      return null;
    }
  }, [chainId, contractAddress, vaultId, beneficiaryWallet]);

  useEffect(() => {
    if (!supabase || !vault) {
      setState('unavailable');
      return;
    }
    const client = supabase;
    const controller = new AbortController();
    const { signal } = controller;
    setState('loading');
    void (async () => {
      try {
        const row = await readRegistrationState(client, scope, signal);
        if (!row) return setState('unavailable');
        if (row.registration_proof === null && row.public_encryption_key === null && row.encryption_key_version === null) {
          return setState('awaiting');
        }
        if (!provider || !savedAddress || connectedAddress?.toLowerCase() !== savedAddress.toLowerCase() || activeChainId !== chainId) {
          return setState('review');
        }
        const expected = { ...vault, owner: enrollmentAddress(savedAddress) };
        if (onChainVaultId !== vault.vaultId) return setState('review');
        const stored = await verifyStoredRegistration(row, expected);
        signal.throwIfAborted();
        if (!stored) return setState('awaiting');
        const live = await readEnrollmentVault(provider, expected);
        signal.throwIfAborted();
        if (live.owner !== expected.owner) return setState('review');
        await requireUnchangedDesignation(provider, stored.registration.invitation);
        if (!signal.aborted) setState('registered');
      } catch {
        if (!signal.aborted) setState('review');
      }
    })();
    return () => controller.abort();
  }, [scope, vault, onChainVaultId, savedAddress, connectedAddress, provider, activeChainId, chainId]);

  type Operation = ReturnType<typeof begin>;
  async function confirmCurrent(registration: BeneficiaryRegistration, operation: Operation) {
    if (!supabase || !vault || onChainVaultId !== vault.vaultId) throw new Error('The saved on-chain vault identifier does not match.');
    const { provider: wallet, signal, check } = operation;
    requireCurrentRegistration(registration);
    const { data } = await supabase.auth.getSession();
    check();
    if (data.session?.user.id !== ownerId) throw new Error('Sign in as the vault owner to continue.');
    const verifiedAddress = await fetchSavedWalletAddress(ownerId).catch(() => null);
    if (!verifiedAddress) throw new Error('Verify your owner wallet in Aevum before importing.');
    const owner = enrollmentAddress(verifiedAddress);
    const expected = { ...vault, owner };
    const row = await readRegistrationState(supabase, scope, signal);
    if (!row) throw new Error('Public key registration requires the Phase 5.5B database migration.');
    requireRegistrationContext(registration, expected, row.enrollment_generation);
    if (await requireEnrollmentWallet(wallet, chainId) !== owner) throw new Error('Connect your verified owner wallet.');
    const live = await readEnrollmentVault(wallet, expected);
    if (live.owner !== owner) throw new Error('The verified wallet is not the current on-chain vault owner.');
    await requireUnchangedDesignation(wallet, registration.invitation);
    if (await requireEnrollmentWallet(wallet, chainId) !== owner) throw new Error('Connect your verified owner wallet.');
    check();
    requireCurrentRegistration(registration);
    return { expected, client: supabase };
  }

  async function run(task: (operation: Operation) => Promise<void>) {
    setError('');
    setBusy(true);
    let operation: Operation | undefined;
    try {
      operation = begin();
      await task(operation);
    } catch (err) {
      if (!operation || operation.isCurrent()) setError(err instanceof Error ? err.message : 'Could not verify the registration.');
    } finally {
      if (!operation || operation.isCurrent()) setBusy(false);
    }
  }

  function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setCandidate(null);
    void run(async (operation) => {
      const registration = await readRegistrationFile(file);
      operation.check();
      await confirmCurrent(registration, operation);
      setCandidate(registration);
    });
  }

  function confirm() {
    if (!candidate) return;
    void run(async (operation) => {
      const { client, expected } = await confirmCurrent(candidate, operation);
      const saved = await persistRegistration(client, scope, expected, candidate, operation.signal);
      operation.check();
      setCandidate(null);
      setState('registered');
      if (saved.created) onRegistered();
    });
  }

  return (
    <section aria-label="Beneficiary public key registration" className="flex flex-col gap-3 border-t border-border pt-4">
      {state === 'loading' && <p role="status" className="text-ink-secondary">Checking public key registration…</p>}
      {state === 'unavailable' && <p className="text-ink-secondary">Public key registration requires the Phase 5.5B database migration.</p>}
      {state === 'awaiting' && !candidate && <p className="text-ink-secondary">Awaiting beneficiary registration.</p>}
      {state === 'review' && <p className="text-ink-secondary">Registration status could not be verified. Check the saved record and connect the verified owner wallet.</p>}
      {state === 'registered' && <div role="status"><p className="font-label text-ink">Encryption key registered</p>
        <p className="text-ink-secondary">Shared asset key synchronization pending.</p>
        <p className="mt-1 text-caption text-ink-secondary">Changing or removing this wallet clears its current registration. Keep the receipt for records associated with that key.</p></div>}
      {state !== 'loading' && state !== 'unavailable' && !candidate && (
        <>
          <button type="button" className={`${button} self-start`} disabled={busy} onClick={() => fileInput.current?.click()}>Import registration</button>
          <input hidden ref={fileInput} type="file" aria-label="Registration JSON file" accept=".json,application/json" onChange={importFile} />
        </>
      )}
      {candidate && (
        <div className="rounded-control border border-border bg-sunken p-4 flex flex-col gap-3">
          <h3 className="font-title text-card-title">Registration ready for confirmation</h3>
          <dl className="grid gap-2">
            <div><dt className="font-label">Beneficiary wallet</dt><dd className="break-all font-mono text-caption">{candidate.invitation.beneficiary}</dd></div>
            <div><dt className="font-label">Public key fingerprint</dt><dd className="break-all font-mono text-caption">{candidate.publicKeyFingerprint}</dd></div>
            <div><dt className="font-label">Purpose</dt><dd>Beneficiary public key registration</dd></div>
          </dl>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} className={`${button} bg-ink text-surface hover:bg-ink/90`} onClick={confirm}>
              {busy ? 'Saving registration…' : 'Confirm registration'}
            </button>
            <button type="button" disabled={busy} className={button} onClick={() => { setCandidate(null); setError(''); }}>Cancel</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-clay">{error}</p>}
    </section>
  );
}
