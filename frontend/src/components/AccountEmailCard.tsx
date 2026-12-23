import { AlertCircle, CheckCircle2, Clock, Mail, RefreshCw } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
  parseEmailChangeRedirectNotice,
  validateEmailChange,
  type EmailChangeRedirectNotice,
} from '../utils/emailUtils';
import { StatusPill } from './StatusPill';

export function AccountEmailCard() {
  const location = useLocation();
  const { profile, updateEmail, refreshUser } = useAuth();

  const currentEmail = profile?.email ?? '';
  const pendingEmail = profile?.pendingEmail ?? null;

  const [newEmail, setNewEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [redirectNotice, setRedirectNotice] = useState<EmailChangeRedirectNotice | null>(() =>
    parseEmailChangeRedirectNotice(location.search, location.hash)
  );

  useEffect(() => {
    const notice = parseEmailChangeRedirectNotice(location.search, location.hash);
    if (notice) {
      setRedirectNotice(notice);
    }
  }, [location.search, location.hash]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;

    setError(null);
    setSuccessMessage(null);
    setRedirectNotice(null);

    const validation = validateEmailChange(currentEmail, newEmail);
    if (!validation.valid) {
      setError(validation.error);
      return;
    }

    setSubmitting(true);
    const result = await updateEmail(validation.normalized);
    setSubmitting(false);

    if (result.error) {
      setError(result.error);
      return;
    }

    setNewEmail('');
    if (result.pendingConfirmation) {
      const target = result.pendingEmail ?? validation.normalized;
      setSuccessMessage(
        `Verification link sent for ${target}. Your registered email stays ${currentEmail} until you complete confirmation.`
      );
    } else {
      setSuccessMessage('Your registered email address has been updated.');
    }
  };

  const handleRefresh = async () => {
    if (refreshing) return;
    setError(null);
    setSuccessMessage(null);
    setRefreshing(true);
    const result = await refreshUser();
    setRefreshing(false);

    if (result.error) {
      setError(result.error);
      return;
    }

    if (result.emailChanged) {
      setRedirectNotice(null);
      setSuccessMessage('Your registered email address has been confirmed and refreshed.');
    } else if (pendingEmail) {
      setSuccessMessage(
        `Confirmation is still pending for ${pendingEmail}. Your registered email remains ${currentEmail}.`
      );
    } else {
      setSuccessMessage('Account email status is up to date.');
    }
  };

  return (
    <article
      id="account-email"
      className="bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-md scroll-mt-24"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-body text-card-title text-ink">Change email address</h2>
          <p className="font-body text-body text-ink-secondary mt-1 text-pretty">
            Update the email address used to sign in to your Aevum account. Your vault, assets, wallet connections, and beneficiary links stay tied to the same account ID.
          </p>
        </div>

        <StatusPill
          tone={pendingEmail ? 'amber' : 'sage'}
          icon={pendingEmail ? Clock : CheckCircle2}
          label={pendingEmail ? 'Change pending' : 'Verified'}
        />
      </div>

      <dl className="p-4 rounded-control bg-sunken/70 border border-border flex flex-col gap-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <dt className="font-caption text-caption uppercase text-ink-secondary">
            Current registered email
          </dt>
          <dd className="font-body text-body-medium text-ink break-all">
            {currentEmail || '—'}
          </dd>
        </div>

        {pendingEmail && (
          <div className="flex flex-wrap items-baseline justify-between gap-2 pt-2 border-t border-border/70">
            <dt className="font-caption text-caption uppercase text-ink-secondary">
              Pending confirmation
            </dt>
            <dd className="font-body text-label text-ink break-all">{pendingEmail}</dd>
          </div>
        )}
      </dl>

      {pendingEmail && (
        <div
          role="status"
          className="p-3.5 rounded-control bg-amber-tint/40 border border-amber/40 flex flex-wrap items-start justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 flex-1 min-w-[220px]">
            <Clock className="w-4 h-4 text-amber shrink-0 mt-0.5" strokeWidth={1.75} />
            <div className="flex flex-col gap-0.5">
              <span className="font-label text-label text-ink">
                Email change pending confirmation
              </span>
              <span className="font-body text-caption text-ink-secondary text-pretty">
                Your current verified address remains {currentEmail}. To finish switching to {pendingEmail}, open the confirmation link sent to your inbox — including your current address if Secure email change is enabled in Supabase.
              </span>
            </div>
          </div>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="min-h-[36px] px-3.5 py-1.5 rounded-control border border-ink bg-surface text-ink font-label text-label inline-flex items-center gap-1.5 hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60 shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} strokeWidth={1.75} />
            <span>{refreshing ? 'Checking…' : 'Refresh status'}</span>
          </button>
        </div>
      )}

      {redirectNotice && (
        <div
          role={redirectNotice.tone === 'error' ? 'alert' : 'status'}
          className={`p-3.5 rounded-control border flex items-start gap-2.5 ${
            redirectNotice.tone === 'error'
              ? 'bg-sunken border-clay/40 text-clay'
              : 'bg-sage-tint/40 border-sage/40 text-ink'
          }`}
        >
          {redirectNotice.tone === 'error' ? (
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.75} />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-sage-deep shrink-0 mt-0.5" strokeWidth={1.75} />
          )}
          <span className="font-body text-label text-pretty">{redirectNotice.message}</span>
        </div>
      )}

      <div className="p-3.5 rounded-control bg-sunken/50 border border-border flex items-start gap-2.5">
        <Mail className="w-4 h-4 text-ink-secondary shrink-0 mt-0.5" strokeWidth={1.75} />
        <p className="font-body text-caption text-ink-secondary text-pretty">
          Supabase Auth handles verification. With <span className="font-medium text-ink">Secure email change</span> enabled (the default), you must click confirmation links sent to <span className="font-medium text-ink">both</span> your current and new email addresses before the change takes effect. If Secure email change is disabled in your Supabase project, only the new address needs confirmation.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-control bg-sunken border border-clay/40 flex items-start gap-2.5 text-clay"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.75} />
          <span className="font-label text-label text-pretty">{error}</span>
        </div>
      )}

      {successMessage && !error && (
        <div
          role="status"
          className="p-3.5 rounded-control bg-sage-tint/40 border border-sage/40 flex items-start gap-2.5 text-sage-deep"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.75} />
          <span className="font-label text-label text-pretty">{successMessage}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex flex-col gap-md" noValidate>
        <div className="flex flex-col gap-sm">
          <label htmlFor="account-new-email" className="font-label text-label text-ink">
            New email address
          </label>
          <input
            id="account-new-email"
            type="email"
            autoComplete="email"
            required
            disabled={submitting}
            value={newEmail}
            onChange={(event) => {
              setNewEmail(event.target.value);
              if (error) setError(null);
            }}
            placeholder="new-email@example.com"
            className="w-full min-h-[44px] px-3.5 py-2.5 rounded-control bg-surface border border-border font-body text-body text-ink placeholder:text-ink-tertiary focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30 disabled:opacity-60"
          />
        </div>

        <footer className="pt-4 border-t border-border flex flex-wrap items-center justify-end gap-3">
          {!pendingEmail && (
            <button
              type="button"
              disabled={refreshing || submitting}
              onClick={() => void handleRefresh()}
              className="min-h-[44px] px-4 py-2 rounded-control border border-border bg-surface text-ink font-label text-label inline-flex items-center gap-2 hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} strokeWidth={1.75} />
              <span>{refreshing ? 'Refreshing…' : 'Refresh status'}</span>
            </button>
          )}
          <button
            type="submit"
            disabled={submitting || !newEmail.trim()}
            className="min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:bg-sunken disabled:text-ink-secondary disabled:border disabled:border-border disabled:cursor-not-allowed"
          >
            {submitting ? 'Sending confirmation…' : 'Change email address'}
          </button>
        </footer>
      </form>
    </article>
  );
}
