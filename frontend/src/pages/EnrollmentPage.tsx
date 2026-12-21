import { CheckCircle2, Download, Eye, EyeOff, Wallet } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { AevumLogo } from '../components/AevumLogo';
import { useEnrollmentOperation } from '../context/useEnrollmentOperation';
import { saveBrowserDownload } from '../services/browserDownload';
import { createBeneficiaryRegistration, requireCurrentRegistration } from '../services/beneficiaryRegistration';
import { readEnrollmentLink, requireCurrentInvitation, type EnrollmentInvitation } from '../services/enrollmentInvitation';
import {
  createEnrollmentRecoveryKit, MAX_ENROLLMENT_KIT_BYTES, recoveryPassphraseError, verifyEnrollmentRecoveryKit,
  type BeneficiaryRegistrationProof, type EnrollmentRecoveryKit,
} from '../services/enrollmentRecoveryKit';
import { connectEnrollmentWallet, enrollmentWalletSigner, requireUnchangedDesignation, verifyEnrollmentWallet } from '../services/enrollmentWallet';

const primary = 'min-h-[44px] w-fit rounded-control bg-ink px-4 py-2 font-label text-label text-surface hover:bg-ink/90 focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60';
const secondary = 'min-h-[44px] w-fit rounded-control border border-ink px-4 py-2 font-label text-label text-ink hover:bg-sunken focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60';
const input = 'min-h-[44px] w-full min-w-0 rounded-control border border-border bg-surface px-3 font-body text-body text-ink focus:outline-none focus:ring-2 focus:ring-sage';

function EnrollmentSession({ invitation }: { invitation: EnrollmentInvitation }) {
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<'create' | 'verify' | 'verified'>('create');
  const [kit, setKit] = useState<EnrollmentRecoveryKit | null>(null);
  const [downloaded, setDownloaded] = useState(false);
  const [visible, setVisible] = useState(false);
  const [expired, setExpired] = useState(false);
  const [verifiedKit, setVerifiedKit] = useState<BeneficiaryRegistrationProof | null>(null);
  const [registrationDownloaded, setRegistrationDownloaded] = useState(false);
  const permissionPending = useRef(false);
  const clearEnrollment = useCallback(() => {
    setConnected(false);
    setMode('create');
    setKit(null);
    setDownloaded(false);
    setVisible(false);
    setVerifiedKit(null);
    setRegistrationDownloaded(false);
  }, []);
  const onWalletChange = useCallback(() => {
    clearEnrollment();
    if (!permissionPending.current) {
      setBusy(false);
      setError('Wallet or network changed. Verify the designated wallet again.');
    }
  }, [clearEnrollment]);
  const { provider, begin, mounted } = useEnrollmentOperation(onWalletChange);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      clearEnrollment();
      setExpired(true);
    }, Math.max(0, invitation.expiresAt * 1000 - Date.now()));
    return () => window.clearTimeout(timer);
  }, [invitation.expiresAt, clearEnrollment]);

  type Operation = ReturnType<typeof begin>;
  async function confirm(operation: Operation) {
    try {
      operation.check();
      requireCurrentInvitation(invitation);
      await verifyEnrollmentWallet(operation.provider, invitation);
      operation.check();
      requireCurrentInvitation(invitation);
    } catch (err) {
      if (operation.isCurrent()) clearEnrollment();
      throw err;
    }
  }

  async function run(action: (operation: Operation) => Promise<void>) {
    setBusy(true);
    setError('');
    let operation: Operation | undefined;
    try {
      operation = begin();
      await confirm(operation);
      await action(operation);
    } catch (err) {
      if (!operation || operation.isCurrent()) setError(err instanceof Error ? err.message : 'Enrollment could not continue.');
    } finally {
      if (!operation || operation.isCurrent()) setBusy(false);
    }
  }

  async function connect() {
    if (!provider) {
      setError('Install MetaMask or another browser wallet to continue.');
      return;
    }
    setBusy(true);
    setError('');
    permissionPending.current = true;
    try {
      await connectEnrollmentWallet(provider);
      // A first permission grant can change accounts. Verify fresh state after the prompt.
    } catch (err) {
      if (mounted.current) {
        setBusy(false);
        setError(err instanceof Error ? err.message : 'Wallet connection did not complete.');
      }
      return;
    } finally {
      permissionPending.current = false;
    }
    if (mounted.current) await run(async () => setConnected(true));
  }

  function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const passphrase = String(data.get('passphrase') ?? '');
    const validationError = recoveryPassphraseError(passphrase, String(data.get('confirmation') ?? ''));
    if (validationError || !data.has('acknowledgement')) {
      setError(validationError ?? 'Acknowledge the recovery consequences to continue.');
      return;
    }
    event.currentTarget.reset();
    setVisible(false);
    void run(async (operation) => {
      const sign = enrollmentWalletSigner(operation.provider, invitation.beneficiary);
      const generated = await createEnrollmentRecoveryKit(invitation, passphrase, async (payload) => {
        await confirm(operation);
        return sign(payload);
      });
      await confirm(operation);
      setKit(generated);
      setMode('verify');
    });
  }

  function download() {
    if (!kit) return;
    void run(async (operation) => {
      saveBrowserDownload(new Blob([JSON.stringify(kit, null, 2)], { type: 'application/json' }),
        'aevum-recovery-kit.json', operation.check);
      setDownloaded(true);
    });
  }

  function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const file = data.get('kit');
    const passphrase = String(data.get('passphrase') ?? '');
    if (!(file instanceof File) || file.size === 0 || file.size > MAX_ENROLLMENT_KIT_BYTES) {
      setError('Select a recovery kit JSON file up to 16 KiB.');
      return;
    }
    event.currentTarget.reset();
    setVisible(false);
    void run(async (operation) => {
      const json = await file.text();
      operation.check();
      const verified = await verifyEnrollmentRecoveryKit(json, passphrase, invitation, kit?.proof.manifest);
      await confirm(operation);
      setKit(null);
      setVerifiedKit(verified);
      setMode('verified');
    });
  }

  function exportRegistration() {
    if (!verifiedKit || invitation.version !== 2) return;
    const currentInvitation = invitation;
    void run(async (operation) => {
      const sign = enrollmentWalletSigner(operation.provider, currentInvitation.beneficiary);
      const registration = await createBeneficiaryRegistration(currentInvitation, verifiedKit, async (payload) => {
        await confirm(operation);
        await requireUnchangedDesignation(operation.provider, currentInvitation);
        operation.check();
        return sign(payload);
      });
      await confirm(operation);
      await requireUnchangedDesignation(operation.provider, currentInvitation);
      requireCurrentRegistration(registration);
      saveBrowserDownload(new Blob([JSON.stringify(registration, null, 2)], { type: 'application/json' }),
        'aevum-beneficiary-registration.json', operation.check);
      setRegistrationDownloaded(true);
    });
  }

  if (expired) return <p role="alert" className="text-clay">The enrollment invitation has expired. Ask the owner for a new link.</p>;

  const visibility = (
    <button type="button" onClick={() => setVisible(!visible)} aria-pressed={visible}
      className="min-h-[44px] px-2 inline-flex items-center gap-1 font-label text-label text-ink-secondary hover:text-ink focus-visible:ring-2 focus-visible:ring-sage">
      {visible ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
      {visible ? 'Hide passphrase' : 'Show passphrase'}
    </button>
  );

  return (
    <div className="flex flex-col gap-5">
      <dl className="grid gap-3 rounded-control bg-sunken p-4 text-ink-secondary">
        <div><dt className="font-label text-label text-ink">Designated wallet</dt><dd className="break-all font-mono text-caption">{invitation.beneficiary}</dd></div>
        <div><dt className="font-label text-label text-ink">Network</dt><dd className="text-caption">{invitation.chainId === 31337 ? 'Hardhat Local (31337)' : `Chain ID ${invitation.chainId}`}</dd></div>
      </dl>

      {!connected && (
        <button type="button" className={`${primary} inline-flex items-center gap-2`} disabled={busy} onClick={() => void connect()}>
          <Wallet size={16} aria-hidden="true" />{busy ? 'Checking wallet…' : 'Connect beneficiary wallet'}
        </button>
      )}

      {connected && mode === 'create' && (
        <form onSubmit={generate} className="flex flex-col gap-4">
          <div>
            <h2 className="font-title text-section-title text-ink">Create a recovery passphrase</h2>
            <p id="recovery-passphrase-help" className="mt-1 text-ink-secondary">Choose a long, unique passphrase with at least 12 characters. It is separate from your MetaMask and Supabase passwords.</p>
          </div>
          <label className="grid gap-1 font-label text-label">Recovery passphrase
            <input name="passphrase" type={visible ? 'text' : 'password'} className={input} aria-describedby="recovery-passphrase-help" autoComplete="off" autoCapitalize="none" spellCheck={false} required />
          </label>
          <label className="grid gap-1 font-label text-label">Confirm recovery passphrase
            <input name="confirmation" type={visible ? 'text' : 'password'} className={input} autoComplete="off" autoCapitalize="none" spellCheck={false} required />
          </label>
          <div>{visibility}</div>
          <label className="flex items-start gap-3 text-ink-secondary">
            <input type="checkbox" name="acknowledgement" className="mt-1 h-4 w-4 shrink-0 accent-sage-deep" required />
            <span>I understand that I need both the kit and my passphrase for future recovery. Losing either can prevent recovery with this key.</span>
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" className={primary} disabled={busy}>{busy ? 'Preparing recovery kit…' : 'Generate recovery kit'}</button>
            <button type="button" className={secondary} disabled={busy} onClick={() => { setMode('verify'); setVisible(false); setError(''); }}>Verify an existing kit</button>
          </div>
          <p className="text-caption text-ink-secondary">Your wallet will ask you to sign the kit’s public verification details.</p>
        </form>
      )}

      {connected && mode === 'verify' && (
        <>
          {kit && (
            <div className="grid justify-items-start gap-2">
              <h2 className="font-title text-section-title text-ink">Download your encrypted kit</h2>
              <p className="text-ink-secondary">Save the JSON file somewhere private. Store your recovery passphrase separately.</p>
              <button type="button" className={`${secondary} inline-flex items-center gap-2`} disabled={busy} onClick={download}>
                <Download size={16} aria-hidden="true" />Download recovery kit
              </button>
            </div>
          )}
          {(!kit || downloaded) && (
            <form onSubmit={verify} className="flex flex-col gap-4">
              <div>
                <h2 className="font-title text-section-title text-ink">Verify a recovery kit</h2>
                <p className="mt-1 text-ink-secondary">Select the JSON file you saved and enter its recovery passphrase.</p>
              </div>
              <label className="grid gap-1 font-label text-label">Recovery kit file
                <input type="file" name="kit" accept=".json,application/json" className={`${input} py-2`} required />
              </label>
              <label className="grid gap-1 font-label text-label">Recovery passphrase
                <input name="passphrase" type={visible ? 'text' : 'password'} className={input} autoComplete="off" autoCapitalize="none" spellCheck={false} required />
              </label>
              <div>{visibility}</div>
              <div className="flex flex-wrap gap-2">
                <button type="submit" className={primary} disabled={busy}>{busy ? 'Verifying recovery kit…' : 'Verify recovery kit'}</button>
                {!kit && <button type="button" className={secondary} disabled={busy} onClick={() => { setMode('create'); setVisible(false); setError(''); }}>Create a new kit</button>}
              </div>
            </form>
          )}
        </>
      )}

      {connected && mode === 'verified' && (
        <div role="status" className="rounded-control border border-sage/40 bg-sunken p-4">
          <h2 className="flex items-center gap-2 font-title text-section-title text-ink"><CheckCircle2 size={20} className="text-sage-deep" aria-hidden="true" />Recovery kit verified</h2>
          <p className="mt-2 text-ink-secondary">The next step is to register your public encryption key with the vault owner. Keep your recovery kit and passphrase private.</p>
          {invitation.version === 2 ? (
            <>
              <button type="button" className={`${primary} mt-3`} disabled={busy} onClick={exportRegistration}>
                {busy ? 'Preparing registration…' : 'Create registration file'}
              </button>
              {registrationDownloaded && <p className="mt-2 text-ink-secondary">Share the registration JSON with the vault owner. Keep the recovery kit private.</p>}
            </>
          ) : <p className="mt-2 text-ink-secondary">Ask the owner for a new invitation that supports public key registration.</p>}
        </div>
      )}
      {error && <p role="alert" className="text-clay">{error}</p>}
    </div>
  );
}

export function EnrollmentPage() {
  const { hash } = useLocation();
  let invitation: EnrollmentInvitation | undefined;
  let error: string | undefined;
  try {
    invitation = readEnrollmentLink(hash);
  } catch (err) {
    error = err instanceof Error ? err.message : 'This enrollment link is invalid.';
  }

  return (
    <main className="min-h-screen bg-canvas px-4 py-8 sm:py-14 text-ink font-body text-body">
      <div className="max-w-xl mx-auto">
        <div className="mb-7 flex items-center">
          <AevumLogo className="h-8 w-auto" />
        </div>
        <section className="rounded-card border border-border bg-surface shadow-card p-6 sm:p-card">
          <header className="mb-6">
            <h1 className="font-title text-section-title text-ink">Beneficiary enrollment</h1>
            <p className="mt-2 text-ink-secondary">Use your designated wallet to create and verify an encrypted recovery kit.</p>
          </header>
          {invitation ? <EnrollmentSession key={hash} invitation={invitation} /> : <p role="alert" className="text-clay">{error}</p>}
        </section>
      </div>
    </main>
  );
}
