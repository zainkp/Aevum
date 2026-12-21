import {
  Archive,
  Clock,
  Inbox,
  LayoutGrid,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import { useEffect } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useVault } from '../context/VaultContext';
import { useEncryption } from '../context/EncryptionContext';
import { encryptionLabel } from './VaultEncryptionControls';
import { AevumLogo } from './AevumLogo';

interface SidebarProps {
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS = [
  { to: '/', label: 'Overview', icon: LayoutGrid, matchPrefix: '/' },
  { to: '/vault', label: 'My Vault', icon: Archive, matchPrefix: '/vault' },
  { to: '/inheritance', label: 'Inheritance', icon: Inbox, matchPrefix: '/inheritance' },
  { to: '/beneficiaries', label: 'Beneficiaries', icon: Users, matchPrefix: '/beneficiaries' },
  { to: '/recovery', label: 'Recovery Settings', icon: SlidersHorizontal, matchPrefix: '/recovery' },
  { to: '/activity', label: 'Activity', icon: Clock, matchPrefix: '/activity' },
];

export function Sidebar({ mobileOpen, onCloseMobile }: SidebarProps) {
  const { pathname } = useLocation();
  const { hasVault } = useVault();
  const { status } = useEncryption();

  useEffect(() => {
    if (!mobileOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCloseMobile();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [mobileOpen, onCloseMobile]);

  const isNavActive = (prefix: string) => {
    if (prefix === '/') return pathname === '/';
    return pathname === prefix || pathname.startsWith(`${prefix}/`);
  };

  return (
    <>
      <div
        className={`fixed inset-0 z-30 bg-ink/30 lg:hidden transition-opacity duration-200 ease-out ${
          mobileOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
        onClick={onCloseMobile}
        aria-hidden="true"
      />

      <aside
        aria-label="Primary navigation"
        className={`w-[264px] shrink-0 min-h-screen bg-canvas border-r border-border flex flex-col justify-between fixed inset-y-0 left-0 z-40 transition-[transform,visibility] duration-200 ease-out lg:translate-x-0 lg:visible ${
          mobileOpen ? 'translate-x-0 visible' : '-translate-x-full invisible'
        }`}
      >
        <div>
          <div className="h-[80px] px-lg flex items-center justify-between gap-3 border-b border-border/60">
            <NavLink
              to="/"
              onClick={onCloseMobile}
              className="inline-flex items-center rounded-control focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
            >
              <AevumLogo className="h-[30px] w-auto" />
            </NavLink>

            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation"
              className="lg:hidden w-11 h-11 -mr-2 rounded-control inline-flex items-center justify-center text-ink-secondary hover:text-ink hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
            >
              <X className="w-4 h-4" strokeWidth={1.75} />
            </button>
          </div>

          <nav className="px-md py-lg flex flex-col gap-xs">
            {NAV_ITEMS.map((item) => {
              const NavIcon = item.icon;
              const active = isNavActive(item.matchPrefix);
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  onClick={onCloseMobile}
                  aria-current={active ? 'page' : undefined}
                  className={`relative w-full min-h-[44px] px-3.5 py-2.5 rounded-control flex items-center gap-3 font-label text-label transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage ${
                    active
                      ? 'bg-sage-tint text-ink'
                      : 'text-ink-secondary hover:text-ink hover:bg-sunken/70'
                  }`}
                >
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute left-0 top-2 bottom-2 w-[2px] bg-sage rounded-full"
                    />
                  )}
                  <NavIcon
                    className={`w-[18px] h-[18px] shrink-0 ${
                      active ? 'text-sage-deep' : 'text-ink-secondary'
                    }`}
                    strokeWidth={1.75}
                  />
                  <span>{item.label}</span>
                </NavLink>
              );
            })}
          </nav>
        </div>

        <div className="p-lg border-t border-border">
          <div className="flex items-start gap-2.5 mb-2.5">
            <Clock className="w-3.5 h-3.5 text-ink-secondary shrink-0 mt-1" strokeWidth={1.75} />
            <p className="font-body text-caption text-ink-secondary leading-relaxed">
              {hasVault ? 'Signed in to Aevum' : 'No vault created yet'}
            </p>
          </div>
          <div className="inline-flex items-center px-2.5 py-1 rounded-control bg-sunken border border-border">
            <span className="font-body text-caption text-ink-secondary">
              Encryption · {encryptionLabel(status)}
            </span>
          </div>
        </div>
      </aside>
    </>
  );
}
