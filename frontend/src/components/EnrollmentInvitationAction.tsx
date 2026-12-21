import { Link2 } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { useEnrollmentOperation } from '../context/useEnrollmentOperation';
import { supabase } from '../lib/supabase';
import { deriveOnChainVaultId } from '../services/contractService';
import {
  approvedDeployment, createEnrollmentInvitation, enrollmentAddress, enrollmentLink, requireCurrentInvitation,
  type EnrollmentInvitation,
} from '../services/enrollmentInvitation';
import { enrollmentCheckpoint, enrollmentWalletSigner, readEnrollmentVault, requireEnrollmentWallet, requireUnchangedDesignation } from '../services/enrollmentWallet';
import { readRegistrationState } from '../services/registrationPersistence';
import { fetchEnrollmentBeneficiaryWallet } from '../services/vaultService';

interface EnrollmentInvitationActionProps {
  ownerId: string;
  vaultId: string;
  beneficiaryId: string;
  beneficiaryWallet: string;
  onChainVaultId: string;
  chainId: number;
  contractAddress: string;
}

export function EnrollmentInvitationAction(props: EnrollmentInvitationActionProps) {
  const [invitation, setInvitation] = useState<EnrollmentInvitation | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const onWalletChange = useCallback(() => {
    setInvitation(null);
    setCopied(false);
    setBusy(false);
    setError('Wallet or network changed. Check your wallet before creating a link.');
  }, []);
  const { begin } = useEnrollmentOperation(onWalletChange);

  async function createInvitation() {
    setBusy(true);
    setInvitation(null);
    setCopied(false);
    setError('');
    let operation: ReturnType<typeof begin> | undefined;
    try {
      operation = begin();
      const { provider, check, signal } = operation;
      const deployment = approvedDeployment(props.chainId, props.contractAddress);
      const beneficiary = enrollmentAddress(props.beneficiaryWallet);
      const vault = { ...deployment, vaultId: props.onChainVaultId, beneficiary };
      const owner = await requireEnrollmentWallet(provider, vault.chainId);

      async function confirmOwner() {
        check();
        const stored = await fetchEnrollmentBeneficiaryWallet(props.ownerId, props.vaultId, props.beneficiaryId);
        check();
        if (enrollmentAddress(stored) !== beneficiary) throw new Error('The saved beneficiary wallet changed. Refresh and try again.');
        const live = await readEnrollmentVault(provider, vault);
        if (live.owner !== owner || await requireEnrollmentWallet(provider, vault.chainId) !== owner) {
          throw new Error('Connect the registered on-chain vault owner wallet.');
        }
        check();
      }

      await confirmOwner();
      const current = supabase && await readRegistrationState(supabase, props, signal);
      if (current?.registration_proof) throw new Error('An encryption key is already registered for this beneficiary.');
      if (current && deriveOnChainVaultId(props.vaultId) !== vault.vaultId) throw new Error('The saved on-chain vault identifier does not match.');
      const designation = current ? { enrollmentGeneration: current.enrollment_generation, ...await enrollmentCheckpoint(provider) } : undefined;
      const signed = await createEnrollmentInvitation({ ...vault, owner }, async (payload) => {
        check();
        return enrollmentWalletSigner(provider, owner)(payload);
      }, undefined, designation);
      await confirmOwner();
      if (signed.version === 2 && supabase) {
        const latest = await readRegistrationState(supabase, props, signal);
        if (latest?.enrollment_generation !== signed.enrollmentGeneration || latest.registration_proof) {
          throw new Error('The saved registration changed while signing. Try again.');
        }
        await requireUnchangedDesignation(provider, signed);
      }
      check();
      requireCurrentInvitation(signed);
      setInvitation(signed);
    } catch (err) {
      if (!operation || operation.isCurrent()) setError(err instanceof Error ? err.message : 'Could not create the invitation.');
    } finally {
      if (!operation || operation.isCurrent()) setBusy(false);
    }
  }

  const link = invitation ? enrollmentLink(invitation, window.location.origin) : '';
  async function copyInvitation() {
    if (!invitation) return;
    setError('');
    try {
      requireCurrentInvitation(invitation);
    } catch (err) {
      setInvitation(null);
      setError(err instanceof Error ? err.message : 'Could not copy the invitation.');
      return;
    }
    try {
      await navigator.clipboard.writeText(link);
      if (input.current) setCopied(true);
    } catch {
      input.current?.select();
      setError('Copy the selected link using your browser.');
    }
  }

  return (
    <section aria-label="Beneficiary enrollment invitation" className="pt-4 border-t border-border flex flex-col gap-3">
      <button
        type="button" onClick={() => void createInvitation()} disabled={busy}
        className="self-start min-h-[44px] px-4 py-2 rounded-control bg-ink text-surface font-label text-label inline-flex items-center gap-2 hover:bg-ink/90 focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60"
      >
        <Link2 className="w-4 h-4" aria-hidden="true" />
        {busy ? 'Creating invitation…' : 'Create enrollment invitation'}
      </button>
      {invitation && (
        <>
          <p role="status" className="font-label text-label text-sage-deep">Invitation available</p>
          <label htmlFor="enrollment-invitation-link" className="font-label text-label text-ink">Enrollment link</label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input id="enrollment-invitation-link" ref={input} value={link} readOnly onFocus={(event) => event.target.select()}
              className="w-full min-w-0 min-h-[44px] px-3 rounded-control bg-sunken border border-border font-mono text-caption text-ink" />
            <button type="button" onClick={() => void copyInvitation()}
              className="min-h-[44px] shrink-0 px-4 rounded-control border border-ink font-label text-label text-ink hover:bg-sunken focus-visible:ring-2 focus-visible:ring-sage">
              Copy link
            </button>
          </div>
          <p className="font-body text-caption text-ink-secondary">Share this link directly with the designated beneficiary. It is valid for seven days.</p>
          {invitation.version === 1 && <p className="font-body text-caption text-ink-secondary">This link supports recovery-kit verification. Public key registration requires the Phase 5.5B database migration and a new link.</p>}
          {copied && <p role="status" className="font-body text-caption text-sage-deep">Link copied.</p>}
        </>
      )}
      {error && <p role="alert" className="font-body text-body text-clay">{error}</p>}
    </section>
  );
}
