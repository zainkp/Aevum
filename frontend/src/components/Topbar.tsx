import {
  AlertCircle,
  Bell,
  CheckCircle2,
  ChevronDown,
  Clock,
  LogOut,
  Mail,
  Menu,
  Wallet,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useEncryption } from '../context/EncryptionContext';
import { ConfirmDialog } from './ConfirmDialog';
import { VaultEncryptionControls } from './VaultEncryptionControls';
import { useVault } from '../context/VaultContext';
import { useWallet } from '../context/WalletContext';
import { formatShortAddress, getChainLabel } from '../services/walletService';

interface TopbarProps {
  title: string;
  onOpenMobileNav: () => void;
}

export function Topbar({ title, onOpenMobileNav }: TopbarProps) {
  const navigate = useNavigate();
  const { profile, signOut } = useAuth();
  const { lockVault } = useEncryption();
  const { beneficiary } = useVault();
  const {
    address,
    savedAddress,
    chainId,
    isMetaMaskInstalled,
    isVerified,
    isConnecting,
    connectAndVerify,
    disconnectWallet,
  } = useWallet();

  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [walletOpen, setWalletOpen] = useState(false);
  const [disconnectDialogOpen, setDisconnectDialogOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const actionsRef = useRef<HTMLDivElement | null>(null);

  const hasUnread = beneficiary?.status === 'Invitation sent';
  const displayName = profile?.fullName || 'Account';
  const displayInitials = profile?.initials || 'AE';
  const displayEmail = profile?.email || '';

  const isMismatch = Boolean(savedAddress && address && !isVerified);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (actionsRef.current && !actionsRef.current.contains(event.target as Node)) {
        setNotifOpen(false);
        setProfileOpen(false);
        setWalletOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setNotifOpen(false);
        setProfileOpen(false);
        setWalletOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const handleLogout = async () => {
    lockVault();
    setSignOutError(null);
    setSigningOut(true);
    const result = await signOut();
    setSigningOut(false);
    if (result.error) {
      setSignOutError(result.error);
      return;
    }
    setProfileOpen(false);
    navigate('/login', { replace: true });
  };

  const handleConfirmDisconnect = async () => {
    if (disconnecting) return;
    setDisconnectError(null);
    setDisconnecting(true);
    const result = await disconnectWallet();
    setDisconnecting(false);
    if (result.error) {
      setDisconnectError(result.error);
      return;
    }
    setDisconnectDialogOpen(false);
  };

  const handleConnectClick = async () => {
    setNotifOpen(false);
    setProfileOpen(false);
    if (!isMetaMaskInstalled) {
      await connectAndVerify();
      navigate('/recovery');
      return;
    }
    await connectAndVerify();
  };

  return (
    <header className="h-[80px] border-b border-border bg-canvas/95 sticky top-0 z-20 px-4 sm:px-8 lg:px-[56px] flex items-center justify-between">
      <div className="max-w-[1080px] w-full mx-auto flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileNav}
            aria-label="Open navigation"
            className="lg:hidden w-11 h-11 -ml-2 rounded-control inline-flex items-center justify-center text-ink-secondary hover:text-ink hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
          >
            <Menu className="w-5 h-5" strokeWidth={1.75} />
          </button>
          <h1 className="font-title text-section-title text-ink truncate">{title}</h1>
        </div>

        <div ref={actionsRef} className="flex items-center gap-0.5 sm:gap-2 xl:gap-md shrink-0 relative">
          <VaultEncryptionControls compact />
          {/* Wallet Pill / Connect Button */}
          {savedAddress ? (
            <button
              type="button"
              onClick={() => {
                setNotifOpen(false);
                setProfileOpen(false);
                setWalletOpen((prev) => !prev);
              }}
              aria-expanded={walletOpen}
              aria-label={`Wallet ${formatShortAddress(isMismatch ? address : savedAddress)}`}
              aria-haspopup="menu"
              className={`min-h-[44px] px-3 py-1.5 rounded-control border font-label text-label inline-flex items-center gap-2 transition-[background-color,border-color,color,transform] duration-state-change ease-state-change active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage ${
                isMismatch
                  ? 'bg-amber-tint/70 border-amber/40 text-ink hover:bg-amber-tint'
                  : 'bg-sage-tint/70 border-sage/35 text-ink hover:bg-sage-tint'
              }`}
            >
              {isMismatch ? (
                <AlertCircle className="w-4 h-4 text-amber shrink-0" strokeWidth={1.75} />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-sage-deep shrink-0" strokeWidth={1.75} />
              )}
              <span className="hidden sm:inline tabular-nums font-mono text-[13px]">
                {formatShortAddress(isMismatch ? address : savedAddress)}
              </span>
            </button>
          ) : (
            <button
              type="button"
              disabled={isConnecting}
              onClick={handleConnectClick}
              aria-label="Connect Wallet"
              className="min-h-[44px] px-3 py-1.5 rounded-control border border-border bg-surface text-ink font-label text-label inline-flex items-center gap-2 hover:bg-sunken active:scale-[0.985] transition-[background-color,border-color,color,transform] duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60 whitespace-nowrap"
            >
              <Wallet className="w-4 h-4 text-ink-secondary shrink-0" strokeWidth={1.75} />
              <span className="hidden sm:inline">
                {isConnecting ? 'Verifying…' : 'Connect Wallet'}
              </span>
            </button>
          )}

          {walletOpen && savedAddress && (
            <div
              role="menu"
              aria-label="Wallet menu"
              className="animate-popover-in absolute right-0 top-[56px] w-[280px] bg-surface border border-border rounded-card p-3 shadow-card z-30 flex flex-col gap-2"
            >
              <div className="px-2.5 py-2 border-b border-border flex flex-col gap-1">
                <span className="font-caption text-caption uppercase text-ink-secondary">
                  {isMismatch ? 'Wallet mismatch' : 'Verified wallet'}
                </span>
                <p className="font-mono text-[12px] text-ink break-all">{savedAddress}</p>
                {chainId !== null && (
                  <p className="font-body text-caption text-ink-secondary">
                    {getChainLabel(chainId)}
                  </p>
                )}
              </div>

              {isMismatch && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={isConnecting}
                  onClick={() => {
                    setWalletOpen(false);
                    void connectAndVerify();
                  }}
                  className="w-full min-h-[44px] px-2.5 py-2 rounded-control inline-flex items-center gap-2.5 font-label text-label text-ink bg-amber-tint/50 hover:bg-amber-tint transition-colors duration-state-change"
                >
                  <Wallet className="w-4 h-4 text-amber" strokeWidth={1.75} />
                  <span>Re-verify connected wallet</span>
                </button>
              )}

              <Link
                to="/recovery"
                role="menuitem"
                onClick={() => setWalletOpen(false)}
                className="w-full min-h-[44px] px-2.5 py-2 rounded-control inline-flex items-center font-label text-label text-ink hover:bg-sunken transition-colors duration-state-change"
              >
                Manage in Recovery Settings
              </Link>

              <button
                type="button"
                role="menuitem"
                disabled={isConnecting || disconnecting}
                onClick={() => {
                  setWalletOpen(false);
                  setDisconnectError(null);
                  setDisconnectDialogOpen(true);
                }}
                className="w-full min-h-[44px] px-2.5 py-2 rounded-control inline-flex items-center font-label text-label text-clay hover:bg-sunken transition-colors duration-state-change"
              >
                Disconnect wallet
              </button>
            </div>
          )}

          {/* Notifications Bell */}
          <button
            type="button"
            onClick={() => {
              setProfileOpen(false);
              setWalletOpen(false);
              setNotifOpen((prev) => !prev);
            }}
            aria-expanded={notifOpen}
            aria-label={hasUnread ? 'Notifications (1 unread)' : 'Notifications'}
            className="relative w-11 h-11 rounded-control inline-flex items-center justify-center text-ink-secondary hover:text-ink hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
          >
            <Bell className="w-5 h-5" strokeWidth={1.75} />
            {hasUnread && (
              <span
                aria-hidden="true"
                className="absolute top-2.5 right-2.5 w-2 h-2 rounded-full bg-amber ring-2 ring-canvas"
              />
            )}
          </button>

          {notifOpen && (
            <div
              role="dialog"
              aria-label="Notifications"
              className="animate-popover-in absolute right-0 top-[56px] w-[320px] max-w-[calc(100vw-2rem)] bg-surface border border-border rounded-card p-md shadow-card z-30 flex flex-col gap-3"
            >
              <div className="flex items-center justify-between">
                <span className="font-caption text-caption uppercase text-ink-secondary">
                  Notifications
                </span>
                <button
                  type="button"
                  onClick={() => setNotifOpen(false)}
                  className="min-h-[44px] px-2 -mr-2 -my-2 rounded-control font-label text-caption text-ink-secondary hover:text-ink hover:bg-sunken transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
                >
                  Close
                </button>
              </div>
              {beneficiary ? (
                <Link
                  to="/beneficiaries"
                  onClick={() => setNotifOpen(false)}
                  className="p-3 rounded-control bg-sunken/70 border border-border flex items-start gap-2.5 hover:border-ink/25 transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
                >
                  {beneficiary.status === 'Verified' ? (
                    <CheckCircle2 className="w-4 h-4 text-sage-deep shrink-0 mt-0.5" strokeWidth={1.75} />
                  ) : (
                    <Clock className="w-4 h-4 text-amber shrink-0 mt-0.5" strokeWidth={1.75} />
                  )}
                  <div className="min-w-0">
                    <p className="font-body text-label text-ink">
                      {beneficiary.status === 'Verified'
                        ? `${beneficiary.name} is verified`
                        : `${beneficiary.name} has not accepted yet`}
                    </p>
                    <p className="font-body text-caption text-ink-secondary mt-0.5">
                      {beneficiary.status === 'Verified'
                        ? 'Ready for continuity recovery'
                        : `Invitation sent ${beneficiary.invitedDate}`}
                    </p>
                  </div>
                </Link>
              ) : (
                <p className="font-body text-body text-ink-secondary py-2">
                  No new notifications.
                </p>
              )}
            </div>
          )}

          {/* Account Menu */}
          <button
            type="button"
            onClick={() => {
              setNotifOpen(false);
              setWalletOpen(false);
              setProfileOpen((prev) => !prev);
            }}
            aria-expanded={profileOpen}
            aria-haspopup="menu"
            className="min-h-[44px] pl-1.5 pr-2.5 py-1 rounded-control inline-flex items-center gap-2.5 hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
          >
            <span className="w-8 h-8 rounded-full bg-sunken border border-border flex items-center justify-center font-label text-caption text-ink">
              {displayInitials}
            </span>
            <span className="hidden md:inline font-label text-label text-ink max-w-[120px] xl:max-w-[180px] truncate">
              {displayName}
            </span>
            <ChevronDown
              className={`hidden sm:block w-4 h-4 text-ink-secondary transition-transform duration-200 ease-out ${
                profileOpen ? 'rotate-180' : ''
              }`}
              strokeWidth={1.75}
            />
          </button>

          {profileOpen && (
            <div
              role="menu"
              aria-label="Account menu"
              className="animate-popover-in absolute right-0 top-[56px] w-[260px] bg-surface border border-border rounded-card p-3 shadow-card z-30 flex flex-col gap-2"
            >
              <div className="px-2.5 py-2 border-b border-border">
                <p className="font-body text-body-medium text-ink truncate">{displayName}</p>
                {displayEmail && (
                  <p className="font-body text-caption text-ink-secondary truncate mt-0.5">
                    {displayEmail}
                  </p>
                )}
                {profile?.pendingEmail && (
                  <p className="font-body text-caption text-amber truncate mt-0.5">
                    Pending: {profile.pendingEmail}
                  </p>
                )}
              </div>

              <Link
                to="/recovery#account-email"
                role="menuitem"
                onClick={() => setProfileOpen(false)}
                className="w-full min-h-[44px] px-2.5 py-2 rounded-control inline-flex items-center gap-2.5 font-label text-label text-ink hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
              >
                <Mail className="w-4 h-4 text-ink-secondary" strokeWidth={1.75} />
                <span>Change email address</span>
              </Link>

              {signOutError && (
                <p role="alert" className="px-2.5 py-1 font-label text-caption text-clay">
                  {signOutError}
                </p>
              )}

              <button
                type="button"
                role="menuitem"
                disabled={signingOut}
                onClick={handleLogout}
                className="w-full min-h-[44px] px-2.5 py-2 rounded-control inline-flex items-center gap-2.5 font-label text-label text-ink hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60"
              >
                <LogOut className="w-4 h-4 text-ink-secondary" strokeWidth={1.75} />
                <span>{signingOut ? 'Signing out…' : 'Log out'}</span>
              </button>
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={disconnectDialogOpen}
        title="Disconnect wallet?"
        description="Are you sure you want to disconnect your wallet from Aevum?"
        details={
          <>
            {savedAddress && (
              <p className="font-mono text-[12px] text-ink break-all">{savedAddress}</p>
            )}
            <p className="font-body text-caption text-ink-secondary text-pretty">
              This clears the saved wallet link from your Aevum profile and vault record (if you have one). You will need to sign a verification message again to reconnect for on-chain actions or inheritance linking. It does not delete your vault, assets, or beneficiaries, change on-chain registrations, or revoke permissions in your browser wallet extension.
            </p>
          </>
        }
        cancelLabel="Cancel"
        confirmLabel="Disconnect wallet"
        confirmingLabel="Disconnecting…"
        tone="danger"
        busy={disconnecting}
        error={disconnectError}
        onCancel={() => {
          setDisconnectError(null);
          setDisconnectDialogOpen(false);
        }}
        onConfirm={() => void handleConfirmDisconnect()}
      />
    </header>
  );
}
