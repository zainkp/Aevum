import { Bell, ChevronDown, Clock, LogOut, Menu } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useVault } from '../context/VaultContext';

interface TopbarProps {
  title: string;
  onOpenMobileNav: () => void;
}

export function Topbar({ title, onOpenMobileNav }: TopbarProps) {
  const navigate = useNavigate();
  const { profile, signOut } = useAuth();
  const { beneficiary } = useVault();

  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const actionsRef = useRef<HTMLDivElement | null>(null);

  const hasUnread = beneficiary?.status === 'Invitation sent';
  const displayName = profile?.fullName || 'Account';
  const displayInitials = profile?.initials || 'AE';
  const displayEmail = profile?.email || '';

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (actionsRef.current && !actionsRef.current.contains(event.target as Node)) {
        setNotifOpen(false);
        setProfileOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setNotifOpen(false);
        setProfileOpen(false);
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

        <div ref={actionsRef} className="flex items-center gap-2 sm:gap-md shrink-0 relative">
          <button
            type="button"
            onClick={() => {
              setProfileOpen(false);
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
              className="absolute right-0 top-[56px] w-[320px] bg-surface border border-border rounded-card p-md shadow-card z-30 flex flex-col gap-3"
            >
              <div className="flex items-center justify-between">
                <span className="font-caption text-caption uppercase text-ink-secondary">
                  Notifications
                </span>
                <button
                  type="button"
                  onClick={() => setNotifOpen(false)}
                  className="font-label text-caption text-ink-secondary hover:text-ink"
                >
                  Close
                </button>
              </div>
              {beneficiary ? (
                <Link
                  to="/beneficiaries"
                  onClick={() => setNotifOpen(false)}
                  className="p-3 rounded-control bg-sunken/70 border border-border flex items-start gap-2.5 hover:border-ink/25 transition-colors duration-state-change"
                >
                  <Clock className="w-4 h-4 text-amber shrink-0 mt-0.5" strokeWidth={1.75} />
                  <div className="min-w-0">
                    <p className="font-body text-label text-ink">
                      {beneficiary.name} has not accepted yet
                    </p>
                    <p className="font-body text-caption text-ink-secondary mt-0.5">
                      Invitation sent {beneficiary.invitedDate}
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

          <button
            type="button"
            onClick={() => {
              setNotifOpen(false);
              setProfileOpen((prev) => !prev);
            }}
            aria-expanded={profileOpen}
            aria-haspopup="menu"
            className="min-h-[44px] pl-1.5 pr-2.5 py-1 rounded-control inline-flex items-center gap-2.5 hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
          >
            <span className="w-8 h-8 rounded-full bg-sunken border border-border flex items-center justify-center font-label text-caption text-ink">
              {displayInitials}
            </span>
            <span className="hidden sm:inline font-label text-label text-ink max-w-[180px] truncate">
              {displayName}
            </span>
            <ChevronDown className="hidden sm:block w-4 h-4 text-ink-secondary" strokeWidth={1.75} />
          </button>

          {profileOpen && (
            <div
              role="menu"
              aria-label="Account menu"
              className="absolute right-0 top-[56px] w-[260px] bg-surface border border-border rounded-card p-3 shadow-card z-30 flex flex-col gap-2"
            >
              <div className="px-2.5 py-2 border-b border-border">
                <p className="font-body text-body-medium text-ink truncate">{displayName}</p>
                {displayEmail && (
                  <p className="font-body text-caption text-ink-secondary truncate mt-0.5">
                    {displayEmail}
                  </p>
                )}
              </div>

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
    </header>
  );
}
