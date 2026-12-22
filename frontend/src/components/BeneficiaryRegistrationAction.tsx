import { AlertCircle, CheckCircle2, Link2, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useEnrollmentOperation } from '../context/useEnrollmentOperation';
import { supabase } from '../lib/supabase';
import { readRegistrationFile, requireCurrentRegistration, type BeneficiaryRegistration } from '../services/beneficiaryRegistration';
import { deriveOnChainVaultId } from '../services/contractService';
import {
  approvedDeployment, createEnrollmentInvitation, enrollmentAddress, enrollmentLink, requireCurrentInvitation,
  type EnrollmentInvitation,
} from '../services/enrollmentInvitation';
import {
  classifyEnrollmentError, enrollmentCheckpoint, enrollmentWalletSigner, EnrollmentVerificationError,
  readEnrollmentVault, requireEnrollmentWallet, requireUnchangedDesignation,
} from '../services/enrollmentWallet';
import {
  cancelRegistrationRenewal, confirmRegistrationRenewal, persistRegistration, readPendingRenewal,
  readRegistrationState, requireRegistrationContext, requireRenewalRegistrationContext,
  startRegistrationRenewal, verifyStoredRegistration,
  type BeneficiaryRegistrationScope, type PendingRegistrationRenewal,
} from '../services/registrationPersistence';
import { releaseServiceOrigin, retireReleaseGeneration } from '../services/releaseService';
import { fetchSavedWalletAddress } from '../services/walletService';

const button = 'min-h-[44px] px-4 py-2 rounded-control border border-ink font-label text-label text-ink hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60';
const primaryButton = 'min-h-[44px] px-4 py-2 rounded-control bg-ink text-surface font-label text-label hover:bg-ink/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60';

interface Props extends BeneficiaryRegistrationScope {
  chainId: number;
  contractAddress: string;
  onChainVaultId: string;
  savedAddress: string | null;
  connectedAddress: string | null;
  activeChainId: number | null;
  onRegistered: () => void;
  onRenewed?: () => void;
}

type VerificationIssue = ReturnType<typeof classifyEnrollmentError>;

export function BeneficiaryRegistrationAction({
  ownerId, vaultId, beneficiaryId, beneficiaryWallet, chainId, contractAddress,
  onChainVaultId, savedAddress, connectedAddress, activeChainId, onRegistered, onRenewed,
}: Props) {
  const scope = useMemo(() => ({ ownerId, vaultId, beneficiaryId, beneficiaryWallet }), [ownerId, vaultId, beneficiaryId, beneficiaryWallet]);
  const [state, setState] = useState<'loading' | 'unavailable' | 'awaiting' | 'registered' | 'review'>('loading');
  const [verificationIssue, setVerificationIssue] = useState<VerificationIssue | null>(null);
  const [existingFingerprint, setExistingFingerprint] = useState<string | null>(null);
  const [existingGeneration, setExistingGeneration] = useState<string | null>(null);
  const [renewalSupported, setRenewalSupported] = useState<boolean>(true);
  const [pendingRenewal, setPendingRenewal] = useState<PendingRegistrationRenewal | null>(null);
  const [renewalInvitation, setRenewalInvitation] = useState<EnrollmentInvitation | null>(null);
  const [renewalCopied, setRenewalCopied] = useState(false);
  const [retiredGenerationToSync, setRetiredGenerationToSync] = useState<string | null>(null);
  const [retireStatus, setRetireStatus] = useState<string>('');
  const [candidate, setCandidate] = useState<BeneficiaryRegistration | null>(null);
  const [candidateMode, setCandidateMode] = useState<'initial' | 'renewal'>('initial');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const renewalFileInput = useRef<HTMLInputElement>(null);
  const linkInput = useRef<HTMLInputElement>(null);
  const releaseBaseUrl = releaseServiceOrigin();

  const onWalletChange = useCallback(() => {
    setCandidate(null);
    setRenewalInvitation(null);
    setRenewalCopied(false);
    setBusy(false);
    setError('Wallet or network changed. Reconnect your verified owner wallet and try again.');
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
      setVerificationIssue(null);
      return;
    }
    const client = supabase;
    const controller = new AbortController();
    const { signal } = controller;
    setState('loading');
    setVerificationIssue(null);
    void (async () => {
      try {
        const [row, renewalState] = await Promise.all([
          readRegistrationState(client, scope, signal),
          readPendingRenewal(client, scope, signal).catch(() => ({ supported: false, renewal: null })),
        ]);
        signal.throwIfAborted();
        setRenewalSupported(renewalState.supported);
        setPendingRenewal(renewalState.renewal);
        if (!row) {
          setExistingFingerprint(null);
          setExistingGeneration(null);
          return setState('unavailable');
        }
        setExistingGeneration(row.enrollment_generation);
        setExistingFingerprint(row.public_key_fingerprint);
        if (row.registration_proof === null && row.public_encryption_key === null && row.encryption_key_version === null) {
          return setState('awaiting');
        }
        if (!provider || !savedAddress || connectedAddress?.toLowerCase() !== savedAddress.toLowerCase() || activeChainId !== chainId) {
          setVerificationIssue({
            code: 'wallet-mismatch',
            title: 'Connect verified owner wallet',
            message: `Connect your verified owner wallet on chain ID ${chainId} to verify this registration against the blockchain.`,
            canRenew: false,
          });
          return setState('review');
        }
        const expected = { ...vault, owner: enrollmentAddress(savedAddress) };
        if (onChainVaultId !== vault.vaultId) {
          setVerificationIssue({
            code: 'invalid-registration-proof',
            title: 'Vault identifier mismatch',
            message: 'The saved on-chain vault identifier does not match this vault.',
            canRenew: false,
          });
          return setState('review');
        }
        const stored = await verifyStoredRegistration(row, expected);
        signal.throwIfAborted();
        if (!stored) return setState('awaiting');
        const live = await readEnrollmentVault(provider, expected);
        signal.throwIfAborted();
        if (live.owner !== expected.owner) {
          throw new EnrollmentVerificationError(
            'wallet-mismatch',
            'The connected wallet does not match the current on-chain vault owner.'
          );
        }
        await requireUnchangedDesignation(provider, stored.registration.invitation);
        if (!signal.aborted) {
          setVerificationIssue(null);
          setState('registered');
        }
      } catch (err) {
        if (!signal.aborted) {
          setVerificationIssue(classifyEnrollmentError(err));
          setState('review');
        }
      }
    })();
    return () => controller.abort();
  }, [scope, vault, onChainVaultId, savedAddress, connectedAddress, provider, activeChainId, chainId, refreshTick]);

  type Operation = ReturnType<typeof begin>;
  async function confirmOwnerLive(operation: Operation) {
    if (!supabase || !vault || onChainVaultId !== vault.vaultId) {
      throw new Error('The saved on-chain vault identifier does not match.');
    }
    const { provider: wallet, signal, check } = operation;
    const { data } = await supabase.auth.getSession();
    check();
    if (data.session?.user.id !== ownerId) throw new Error('Sign in as the vault owner to continue.');
    const verifiedAddress = await fetchSavedWalletAddress(ownerId).catch(() => null);
    if (!verifiedAddress) throw new Error('Verify your owner wallet in Aevum before continuing.');
    const owner = enrollmentAddress(verifiedAddress);
    const expected = { ...vault, owner };
    if (await requireEnrollmentWallet(wallet, chainId) !== owner) {
      throw new EnrollmentVerificationError('wallet-mismatch', 'Connect your verified owner wallet.');
    }
    const live = await readEnrollmentVault(wallet, expected);
    if (live.owner !== owner) {
      throw new EnrollmentVerificationError('wallet-mismatch', 'The verified wallet is not the current on-chain vault owner.');
    }
    if (await requireEnrollmentWallet(wallet, chainId) !== owner) {
      throw new EnrollmentVerificationError('wallet-mismatch', 'Connect your verified owner wallet.');
    }
    check();
    return { expected, client: supabase, signal, wallet, check };
  }

  async function confirmCurrent(registration: BeneficiaryRegistration, operation: Operation) {
    requireCurrentRegistration(registration);
    const ctx = await confirmOwnerLive(operation);
    const row = await readRegistrationState(ctx.client, scope, ctx.signal);
    if (!row) throw new Error('Public key registration requires the Phase 5.5B database migration.');
    requireRegistrationContext(registration, ctx.expected, row.enrollment_generation);
    await requireUnchangedDesignation(ctx.wallet, registration.invitation);
    if (await requireEnrollmentWallet(ctx.wallet, chainId) !== ctx.expected.owner) {
      throw new EnrollmentVerificationError('wallet-mismatch', 'Connect your verified owner wallet.');
    }
    ctx.check();
    requireCurrentRegistration(registration);
    return { expected: ctx.expected, client: ctx.client };
  }

  async function confirmRenewalCandidate(
    registration: BeneficiaryRegistration,
    renewal: PendingRegistrationRenewal,
    operation: Operation
  ) {
    requireCurrentRegistration(registration);
    const ctx = await confirmOwnerLive(operation);
    const row = await readRegistrationState(ctx.client, scope, ctx.signal);
    if (!row) throw new Error('Public key registration requires the Phase 5.5B database migration.');
    if (row.enrollment_generation !== renewal.previous_enrollment_generation) {
      throw new Error('The beneficiary enrollment generation changed while renewal was pending. Refresh and start a new renewal.');
    }
    requireRenewalRegistrationContext(registration, ctx.expected, renewal);
    await requireUnchangedDesignation(ctx.wallet, registration.invitation);
    if (await requireEnrollmentWallet(ctx.wallet, chainId) !== ctx.expected.owner) {
      throw new EnrollmentVerificationError('wallet-mismatch', 'Connect your verified owner wallet.');
    }
    ctx.check();
    requireCurrentRegistration(registration);
    return { expected: ctx.expected, client: ctx.client };
  }

  async function run(task: (operation: Operation) => Promise<void>) {
    setError('');
    setNotice('');
    setBusy(true);
    let operation: Operation | undefined;
    try {
      operation = begin();
      await task(operation);
    } catch (err) {
      if (!operation || operation.isCurrent()) {
        setError(err instanceof Error ? err.message : 'Could not verify the registration.');
      }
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
      setCandidateMode('initial');
      setCandidate(registration);
    });
  }

  function confirmInitial() {
    if (!candidate) return;
    void run(async (operation) => {
      const { client, expected } = await confirmCurrent(candidate, operation);
      const saved = await persistRegistration(client, scope, expected, candidate, operation.signal);
      operation.check();
      setCandidate(null);
      setVerificationIssue(null);
      setExistingFingerprint(saved.registration.publicKeyFingerprint);
      setExistingGeneration(saved.registration.invitation.enrollmentGeneration);
      setState('registered');
      if (saved.created) onRegistered();
    });
  }

  function handleStartRenewal() {
    void run(async (operation) => {
      const ctx = await confirmOwnerLive(operation);
      const renewal = await startRegistrationRenewal(ctx.client, scope, ctx.signal);
      operation.check();
      setRenewalSupported(true);
      setPendingRenewal(renewal);
      setRenewalInvitation(null);
      setRenewalCopied(false);
      setCandidate(null);
      setRetiredGenerationToSync(null);
      setRetireStatus('');
      setNotice('Renewal started. Your existing registration remains active until you confirm the renewed registration.');
    });
  }

  function handleCreateRenewalInvitation() {
    if (!pendingRenewal) return;
    const activeRenewal = pendingRenewal;
    setRenewalInvitation(null);
    setRenewalCopied(false);
    void run(async (operation) => {
      const ctx = await confirmOwnerLive(operation);
      const checkpoint = await enrollmentCheckpoint(ctx.wallet);
      const signed = await createEnrollmentInvitation(
        ctx.expected,
        async (payload) => {
          ctx.check();
          return enrollmentWalletSigner(ctx.wallet, ctx.expected.owner)(payload);
        },
        undefined,
        {
          enrollmentGeneration: activeRenewal.pending_enrollment_generation,
          ...checkpoint,
        }
      );
      await confirmOwnerLive(operation);
      const currentRenewal = await readPendingRenewal(ctx.client, scope, ctx.signal);
      if (currentRenewal.renewal?.id !== activeRenewal.id) {
        throw new Error('The pending registration renewal changed while signing. Try again.');
      }
      if (signed.version !== 2) {
        throw new Error('Renewal invitation must include a database generation and chain checkpoint.');
      }
      await requireUnchangedDesignation(ctx.wallet, signed);
      ctx.check();
      requireCurrentInvitation(signed);
      setRenewalInvitation(signed);
    });
  }

  async function copyRenewalInvitation() {
    if (!renewalInvitation) return;
    const link = enrollmentLink(renewalInvitation, window.location.origin);
    setError('');
    try {
      requireCurrentInvitation(renewalInvitation);
    } catch (err) {
      setRenewalInvitation(null);
      setError(err instanceof Error ? err.message : 'Could not copy the renewal link.');
      return;
    }
    try {
      await navigator.clipboard.writeText(link);
      if (linkInput.current) setRenewalCopied(true);
    } catch {
      linkInput.current?.select();
      setError('Copy the selected link using your browser.');
    }
  }

  function importRenewalFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !pendingRenewal) return;
    const activeRenewal = pendingRenewal;
    setCandidate(null);
    void run(async (operation) => {
      const registration = await readRegistrationFile(file);
      operation.check();
      await confirmRenewalCandidate(registration, activeRenewal, operation);
      setCandidateMode('renewal');
      setCandidate(registration);
    });
  }

  function handleConfirmRenewal() {
    if (!candidate || !pendingRenewal) return;
    const activeRenewal = pendingRenewal;
    void run(async (operation) => {
      const { client, expected } = await confirmRenewalCandidate(candidate, activeRenewal, operation);
      const saved = await confirmRegistrationRenewal(client, scope, expected, activeRenewal, candidate, operation.signal);
      operation.check();
      setCandidate(null);
      setPendingRenewal(null);
      setRenewalInvitation(null);
      setRenewalCopied(false);
      setVerificationIssue(null);
      setExistingFingerprint(saved.registration.publicKeyFingerprint);
      setExistingGeneration(saved.newEnrollmentGeneration);
      setRetiredGenerationToSync(saved.previousEnrollmentGeneration);
      setRetireStatus('');
      setState('registered');
      setNotice('Registration renewed against the current chain. Shared encrypted assets must be resynchronized, and the beneficiary should re-link their account on Inheritance.');
      onRenewed?.();
    });
  }

  async function handleCancelRenewal() {
    if (!pendingRenewal || !supabase) return;
    const activeRenewal = pendingRenewal;
    setError('');
    setNotice('');
    setBusy(true);
    const controller = new AbortController();
    try {
      const { data } = await supabase.auth.getSession();
      if (data.session?.user.id !== ownerId) throw new Error('Sign in as the vault owner to continue.');
      await cancelRegistrationRenewal(supabase, activeRenewal.id, controller.signal);
      setPendingRenewal(null);
      setRenewalInvitation(null);
      setRenewalCopied(false);
      setCandidate(null);
      setNotice('Pending renewal cancelled. Your existing registration was not modified.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel the pending registration renewal.');
    } finally {
      setBusy(false);
    }
  }

  function handleRetireLocalRelease() {
    if (!releaseBaseUrl || !retiredGenerationToSync) return;
    const targetGen = retiredGenerationToSync;
    void run(async (operation) => {
      const ctx = await confirmOwnerLive(operation);
      const result = await retireReleaseGeneration({
        releaseBaseUrl,
        chainId: ctx.expected.chainId,
        contractAddress: ctx.expected.contractAddress,
        vaultId,
        onChainVaultId: ctx.expected.vaultId,
        ownerWallet: ctx.expected.owner,
        enrollmentGeneration: targetGen,
        signTypedData: (payload) => {
          ctx.check();
          return enrollmentWalletSigner(ctx.wallet, ctx.expected.owner)(payload);
        },
        signal: ctx.signal,
      });
      ctx.check();
      setRetiredGenerationToSync(null);
      setRetireStatus(
        result.retired > 0
          ? `Retired ${result.retired} previous release ${result.retired === 1 ? 'record' : 'records'} on the local release service.`
          : 'No active previous release records remained on the local release service.'
      );
    });
  }

  const renewalLink = renewalInvitation ? enrollmentLink(renewalInvitation, window.location.origin) : '';
  const hasExistingRegistration = Boolean(existingGeneration && existingFingerprint && state !== 'awaiting' && state !== 'unavailable' && state !== 'loading');
  const canStartRenewal =
    hasExistingRegistration &&
    !pendingRenewal &&
    verificationIssue?.code !== 'vault-recovered';
  const fingerprintMatchesExisting = Boolean(
    candidate && existingFingerprint && candidate.publicKeyFingerprint === existingFingerprint
  );

  return (
    <section aria-label="Beneficiary public key registration" className="flex flex-col gap-3 border-t border-border pt-4">
      {state === 'loading' && <p role="status" className="text-ink-secondary">Checking public key registration…</p>}
      {state === 'unavailable' && <p className="text-ink-secondary">Public key registration requires the Phase 5.5B database migration.</p>}
      {state === 'awaiting' && !candidate && <p className="text-ink-secondary">Awaiting beneficiary registration.</p>}

      {state === 'review' && verificationIssue && (
        <div
          role="status"
          className={`rounded-control border p-3.5 flex flex-col gap-2 ${
            verificationIssue.code === 'checkpoint-unavailable' ||
            verificationIssue.code === 'checkpoint-hash-mismatch' ||
            verificationIssue.code === 'designation-changed'
              ? 'bg-amber-tint/40 border-amber/40'
              : 'bg-sunken border-border'
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertCircle
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  verificationIssue.code === 'checkpoint-unavailable' ||
                  verificationIssue.code === 'checkpoint-hash-mismatch' ||
                  verificationIssue.code === 'designation-changed'
                    ? 'text-amber'
                    : 'text-ink-secondary'
                }`}
                strokeWidth={1.75}
              />
              <div className="flex flex-col gap-0.5 min-w-0">
                <span className="font-label text-label text-ink">{verificationIssue.title}</span>
                <span className="font-body text-caption text-ink-secondary text-pretty">
                  {verificationIssue.message}
                </span>
              </div>
            </div>
            {(verificationIssue.code === 'rpc-unavailable' || verificationIssue.code === 'history-unavailable') && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setRefreshTick((tick) => tick + 1)}
                className="min-h-[36px] shrink-0 px-3 py-1.5 rounded-control border border-ink bg-surface font-label text-caption text-ink inline-flex items-center gap-1.5 hover:bg-sunken"
              >
                <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.75} />
                Retry
              </button>
            )}
          </div>
        </div>
      )}

      {state === 'registered' && (
        <div role="status">
          <p className="font-label text-ink">Encryption key registered</p>
          <p className="text-ink-secondary">Shared asset key synchronization pending.</p>
          <p className="mt-1 text-caption text-ink-secondary">Changing or removing this wallet clears its current registration. Keep the receipt for records associated with that key.</p>
        </div>
      )}

      {retiredGenerationToSync && releaseBaseUrl && (
        <div role="status" className="rounded-control border border-border bg-sunken p-3.5 flex flex-wrap items-center justify-between gap-3">
          <p className="font-body text-caption text-ink-secondary flex-1 min-w-[220px]">
            Superseded release records are already blocked by blockchain checkpoint verification. You can also mark the previous generation retired in the local release service now.
          </p>
          <button type="button" disabled={busy} onClick={handleRetireLocalRelease} className={button}>
            Retire previous release records
          </button>
        </div>
      )}
      {retireStatus && (
        <p role="status" className="font-body text-caption text-sage-deep inline-flex items-center gap-1.5">
          <CheckCircle2 className="w-4 h-4 shrink-0" strokeWidth={1.75} />
          <span>{retireStatus}</span>
        </p>
      )}

      {state !== 'loading' && state !== 'unavailable' && !candidate && !pendingRenewal && (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={button} disabled={busy} onClick={() => fileInput.current?.click()}>
            Import registration
          </button>
          <input hidden ref={fileInput} type="file" aria-label="Registration JSON file" accept=".json,application/json" onChange={importFile} />
          {canStartRenewal && (
            <button
              type="button"
              className={verificationIssue?.canRenew ? primaryButton : button}
              disabled={busy}
              onClick={handleStartRenewal}
            >
              {busy ? 'Starting renewal…' : 'Start registration renewal'}
            </button>
          )}
        </div>
      )}

      {hasExistingRegistration && !renewalSupported && !pendingRenewal && verificationIssue?.canRenew && (
        <p className="font-body text-caption text-ink-secondary">
          Two-stage renewal requires the Phase 6.2B database migration (supabase/proposals/phase_6_2b_registration_renewal.sql).
        </p>
      )}

      {pendingRenewal && !candidate && (
        <div className="rounded-control border border-border bg-sunken p-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="font-title text-card-title text-ink">Registration renewal pending</h3>
              <p className="font-body text-caption text-ink-secondary mt-0.5 text-pretty">
                Your existing registration remains intact until you import and confirm a fresh registration signed for the new generation. The beneficiary can reuse their existing encrypted recovery kit.
              </p>
            </div>
            <button type="button" disabled={busy} onClick={handleCancelRenewal} className={button}>
              Cancel renewal
            </button>
          </div>
          <dl className="grid gap-1.5 text-caption">
            <div>
              <dt className="font-label text-ink">Previous generation</dt>
              <dd className="font-mono break-all text-ink-secondary">{pendingRenewal.previous_enrollment_generation}</dd>
            </div>
            <div>
              <dt className="font-label text-ink">Pending renewal generation</dt>
              <dd className="font-mono break-all text-ink">{pendingRenewal.pending_enrollment_generation}</dd>
            </div>
          </dl>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={busy} onClick={handleCreateRenewalInvitation} className={`${primaryButton} inline-flex items-center gap-2`}>
              <Link2 className="w-4 h-4" aria-hidden="true" />
              {busy ? 'Preparing link…' : 'Create renewal invitation'}
            </button>
            <button type="button" disabled={busy} onClick={() => renewalFileInput.current?.click()} className={button}>
              Import renewed registration
            </button>
            <input
              hidden
              ref={renewalFileInput}
              type="file"
              aria-label="Renewed registration JSON file"
              accept=".json,application/json"
              onChange={importRenewalFile}
            />
          </div>
          {renewalInvitation && (
            <div className="flex flex-col gap-2 pt-2 border-t border-border">
              <p role="status" className="font-label text-label text-sage-deep">Renewal invitation available</p>
              <label htmlFor="renewal-invitation-link" className="font-label text-label text-ink">Renewal enrollment link</label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="renewal-invitation-link"
                  ref={linkInput}
                  value={renewalLink}
                  readOnly
                  onFocus={(event) => event.target.select()}
                  className="w-full min-w-0 min-h-[44px] px-3 rounded-control bg-surface border border-border font-mono text-caption text-ink"
                />
                <button type="button" onClick={() => void copyRenewalInvitation()} className={`${button} shrink-0`}>
                  Copy renewal link
                </button>
              </div>
              <p className="font-body text-caption text-ink-secondary">
                Share this link directly with the designated beneficiary. They should choose &ldquo;Verify an existing kit&rdquo; to keep their current recovery kit and passphrase, then export a fresh registration file.
              </p>
              {renewalCopied && <p role="status" className="font-body text-caption text-sage-deep">Renewal link copied.</p>}
            </div>
          )}
        </div>
      )}

      {candidate && candidateMode === 'initial' && (
        <div className="rounded-control border border-border bg-sunken p-4 flex flex-col gap-3">
          <h3 className="font-title text-card-title">Registration ready for confirmation</h3>
          <dl className="grid gap-2">
            <div><dt className="font-label">Beneficiary wallet</dt><dd className="break-all font-mono text-caption">{candidate.invitation.beneficiary}</dd></div>
            <div><dt className="font-label">Public key fingerprint</dt><dd className="break-all font-mono text-caption">{candidate.publicKeyFingerprint}</dd></div>
            <div><dt className="font-label">Purpose</dt><dd>Beneficiary public key registration</dd></div>
          </dl>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} className={primaryButton} onClick={confirmInitial}>
              {busy ? 'Saving registration…' : 'Confirm registration'}
            </button>
            <button type="button" disabled={busy} className={button} onClick={() => { setCandidate(null); setError(''); }}>Cancel</button>
          </div>
        </div>
      )}

      {candidate && candidateMode === 'renewal' && pendingRenewal && (
        <div className="rounded-control border border-border bg-sunken p-4 flex flex-col gap-3">
          <h3 className="font-title text-card-title">Renewal ready for confirmation</h3>
          <dl className="grid gap-2">
            <div><dt className="font-label">Beneficiary wallet</dt><dd className="break-all font-mono text-caption">{candidate.invitation.beneficiary}</dd></div>
            <div>
              <dt className="font-label">Public key fingerprint</dt>
              <dd className="break-all font-mono text-caption">{candidate.publicKeyFingerprint}</dd>
              <dd className="font-body text-caption text-ink-secondary mt-0.5">
                {fingerprintMatchesExisting
                  ? 'Matches the existing registered encryption key (recovery kit retained).'
                  : 'Differs from the previously registered encryption key.'}
              </dd>
            </div>
            <div><dt className="font-label">Previous generation</dt><dd className="break-all font-mono text-caption text-ink-secondary">{pendingRenewal.previous_enrollment_generation}</dd></div>
            <div><dt className="font-label">New generation</dt><dd className="break-all font-mono text-caption">{pendingRenewal.pending_enrollment_generation}</dd></div>
            <div><dt className="font-label">Current checkpoint block</dt><dd className="font-mono text-caption">{candidate.invitation.designationBlock}</dd></div>
          </dl>
          <p className="font-body text-caption text-ink-secondary">
            Confirming rotates the enrollment generation, retires superseded release envelopes, and clears old beneficiary account links. Your owner access to encrypted assets is unaffected, and you can resynchronize shared assets afterwards.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} className={primaryButton} onClick={handleConfirmRenewal}>
              {busy ? 'Confirming renewal…' : 'Confirm renewal'}
            </button>
            <button type="button" disabled={busy} className={button} onClick={() => { setCandidate(null); setError(''); }}>Cancel</button>
          </div>
        </div>
      )}

      {notice && !error && <p role="status" className="font-body text-caption text-sage-deep">{notice}</p>}
      {error && <p role="alert" className="text-clay">{error}</p>}
    </section>
  );
}
