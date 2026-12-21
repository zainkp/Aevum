import {
  Lock,
  Paperclip,
  Pencil,
  Plus,
  Search,
  Trash2,
  Users,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { AssetDownloadAction } from '../components/AssetDownloadAction';
import { EmptyDialIllustration } from '../components/DialMark';
import { SharedKeySyncAction } from '../components/SharedKeySyncAction';
import { StatusPill } from '../components/StatusPill';
import { VaultEncryptionControls } from '../components/VaultEncryptionControls';
import { ASSET_CATEGORIES, ASSET_CATEGORY_MAP } from '../config/assetCategories';
import { useVault } from '../context/VaultContext';
import { useEncryption } from '../context/EncryptionContext';
import { sharingPending, storageLabel } from '../services/assetContent';
import type { AssetCategory } from '../types/aevum';

type TabId = 'All' | AssetCategory;

const CATEGORY_IDS = ASSET_CATEGORIES.map((c) => c.id);

export function MyVaultPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { beneficiary, deleteAsset } = useVault();
  const { visibleAssets: assets, status } = useEncryption();
  const { state } = useLocation();
  const [notice, setNotice] = useState(state?.completed ? state.activitySaved === false
    ? 'Completed · Encrypted asset saved. Activity could not be recorded.'
    : state.releaseSynced === false
    ? 'Completed · Encrypted asset saved. Key pending — retry synchronization below.'
    : 'Completed · Encrypted asset saved.' : '');
  useEffect(() => {
    if (!notice) return;
    if (state?.completed) navigate('/vault', { replace: true, state: null });
    const timer = setTimeout(() => setNotice(''), 8000);
    return () => clearTimeout(timer);
  }, [notice, state, navigate]);

  const initialCatParam = searchParams.get('category');
  const initialCategory: TabId =
    initialCatParam && CATEGORY_IDS.includes(initialCatParam as AssetCategory)
      ? (initialCatParam as AssetCategory)
      : 'All';

  const [activeCategory, setActiveCategory] = useState<TabId>(initialCategory);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>(assets[0]?.id ?? '');
  useEffect(() => {
    if (status !== 'unlocked') setSearchQuery('');
  }, [status]);

  useEffect(() => {
    const param = searchParams.get('category');
    if (param && CATEGORY_IDS.includes(param as AssetCategory)) {
      setActiveCategory(param as AssetCategory);
    } else if (!param) {
      setActiveCategory('All');
    }
  }, [searchParams]);

  const categoryTabs = useMemo(
    () => [
      { id: 'All' as const, label: 'All', count: assets.length },
      ...ASSET_CATEGORIES.map((cat) => ({
        id: cat.id,
        label: cat.id,
        count: assets.filter((a) => a.category === cat.id).length,
      })),
    ],
    [assets]
  );

  const filteredAssets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return assets.filter((asset) => {
      const matchesCat = activeCategory === 'All' || asset.category === activeCategory;
      const matchesSearch =
        !q ||
        asset.title.toLowerCase().includes(q) ||
        asset.category.toLowerCase().includes(q) ||
        asset.description.toLowerCase().includes(q);
      return matchesCat && matchesSearch;
    });
  }, [assets, activeCategory, searchQuery]);

  const selectedAsset =
    filteredAssets.find((a) => a.id === selectedId) ?? filteredAssets[0] ?? null;
  const readable = selectedAsset?.encryptionVersion === null || selectedAsset?.metadataState === 'unlocked';

  const beneficiaryFirstName = beneficiary?.name.split(' ')[0] ?? 'your beneficiary';

  const handleSelectCategory = (tabId: TabId) => {
    setActiveCategory(tabId);
    if (tabId === 'All') {
      searchParams.delete('category');
    } else {
      searchParams.set('category', tabId);
    }
    setSearchParams(searchParams, { replace: true });
  };

  if (assets.length === 0) {
    return (
      <AppShell title="My Vault">
        <div className="max-w-[1080px] w-full mx-auto flex flex-col gap-lg">
          <div className="flex items-center justify-between gap-4 pb-md border-b border-border">
            <span className="font-caption text-caption uppercase text-ink-secondary tabular-nums">
              0 assets saved
            </span>
          </div>

          <VaultEncryptionControls />

          <section
            aria-label="Empty vault state"
            className="bg-surface border border-border rounded-card px-6 sm:px-card py-[64px] shadow-card flex flex-col items-center text-center"
          >
            <EmptyDialIllustration />

            <h2 className="font-title text-section-title text-ink mt-lg">
              Your vault is ready for its first asset
            </h2>

            <p className="font-body text-body text-ink-secondary max-w-md mt-3 text-pretty">
              Organize financial references, account continuity instructions, Web3 references, or personal memories so {beneficiaryFirstName} knows where everything lives.
            </p>

            <div className="mt-lg">
              <Link
                to="/vault/new"
                className="min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label inline-flex items-center gap-2 hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
              >
                <Plus className="w-4 h-4" strokeWidth={1.75} />
                <span>Add an asset</span>
              </Link>
            </div>

            <div className="mt-lg pt-lg border-t border-border/70 flex flex-wrap items-center justify-center gap-3">
              {ASSET_CATEGORIES.map((cat) => {
                const CatIcon = cat.icon;
                return (
                  <Link
                    key={cat.id}
                    to={`/vault/new?category=${encodeURIComponent(cat.id)}`}
                    className="min-h-[44px] px-4 py-2 rounded-full bg-sunken border border-border text-ink font-label text-label inline-flex items-center gap-2 hover:border-ink/25 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
                  >
                    <CatIcon className="w-4 h-4 text-sage-deep" strokeWidth={1.75} />
                    <span>{cat.id}</span>
                  </Link>
                );
              })}
            </div>
          </section>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell title="My Vault">
      <div className="max-w-[1080px] mx-auto flex flex-col gap-lg">
        {/* Vault Summary & Action Bar (no duplicate page title) */}
        <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-md border-b border-border">
          <div className="flex flex-col gap-1">
            <span className="font-caption text-caption uppercase text-ink-secondary tabular-nums">
              {assets.length} {assets.length === 1 ? 'asset' : 'assets'} saved
            </span>
            <p className="font-body text-body text-ink-secondary text-pretty">
              References, continuity instructions, and personal files organized for your beneficiary.
            </p>
          </div>

          <Link
            to="/vault/new"
            className="min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label inline-flex items-center justify-center gap-2 hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 focus-visible:ring-offset-canvas whitespace-nowrap self-start sm:self-auto shrink-0"
          >
            <Plus className="w-4 h-4" strokeWidth={1.75} />
            <span>Add an asset</span>
          </Link>
        </section>

        {notice && <p role="status" className="font-body text-label text-ink-secondary">{notice}</p>}
        <VaultEncryptionControls />
        <SharedKeySyncAction />

        {/* Category Tabs + Search Field */}
        <section
          aria-label="Filter and search assets"
          className="flex flex-col lg:flex-row lg:items-center justify-between gap-md"
        >
          <div className="flex flex-wrap items-center gap-sm" role="tablist" aria-label="Asset categories">
            {categoryTabs.map((tab) => {
              const isActive = activeCategory === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => handleSelectCategory(tab.id)}
                  className={`min-h-[44px] px-3.5 py-2 rounded-control font-label text-label inline-flex items-center gap-2 border transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage whitespace-nowrap ${
                    isActive
                      ? 'bg-sage-tint border-sage/40 text-ink'
                      : 'bg-surface border-border text-ink-secondary hover:text-ink hover:bg-sunken/60'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="font-caption text-caption text-ink-secondary tabular-nums">
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="relative w-full lg:w-64 shrink-0">
            <Search
              className="w-4 h-4 text-ink-secondary absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              strokeWidth={1.75}
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search assets…"
              aria-label="Search assets"
              className="w-full min-h-[44px] pl-10 pr-3.5 py-2 rounded-control bg-surface border border-border font-body text-body text-ink placeholder:text-ink-tertiary focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30"
            />
          </div>
        </section>

        {/* 8-col Asset List + 4-col Sticky Detail Panel */}
        <section
          aria-label="Vault assets and details"
          className="grid grid-cols-1 lg:grid-cols-12 gap-card items-start"
        >
          {/* Left: Asset List (8 cols) */}
          <div className="lg:col-span-8 bg-surface border border-border rounded-card overflow-hidden shadow-card">
            {filteredAssets.length === 0 ? (
              <div className="p-card py-12 flex flex-col items-center text-center gap-3">
                <p className="font-body text-body-medium text-ink">No matching assets</p>
                <p className="font-body text-body text-ink-secondary max-w-sm">
                  Try clearing your search or switching back to all categories.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    handleSelectCategory('All');
                  }}
                  className="min-h-[44px] px-4 py-2 rounded-control border border-border text-ink font-label text-label hover:bg-sunken transition-colors duration-state-change"
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <ul className="divide-y divide-border" role="listbox" aria-label="Saved assets">
                {filteredAssets.map((asset) => {
                  const CatIcon = ASSET_CATEGORY_MAP[asset.category].icon;
                  const isSelected = selectedAsset?.id === asset.id;
                  return (
                    <li key={asset.id}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => setSelectedId(asset.id)}
                        className={`w-full text-left px-5 sm:px-card py-4 flex flex-wrap sm:flex-nowrap items-center justify-between gap-4 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sage ${
                          isSelected ? 'bg-sunken' : 'bg-surface hover:bg-sunken/50'
                        }`}
                      >
                        <div className="flex items-center gap-3.5 min-w-0">
                          <span
                            className={`w-10 h-10 rounded-control border border-border flex items-center justify-center shrink-0 ${
                              isSelected ? 'bg-surface text-ink' : 'bg-sunken text-ink-secondary'
                            }`}
                          >
                            <CatIcon className="w-[18px] h-[18px]" strokeWidth={1.75} />
                          </span>
                          <div className="min-w-0">
                            <p className="font-body text-body-medium text-ink truncate">
                              {asset.title}
                            </p>
                            <p className="font-label text-label text-ink-secondary truncate">
                              {asset.isDraft && 'Draft · '}{storageLabel(asset)}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-4 shrink-0">
                          <StatusPill
                            tone={!asset.sharedWithMeera ? 'sunken' : asset.encryptionVersion === null ? 'sage' : 'amber'}
                            icon={asset.sharedWithMeera ? Users : Lock}
                            label={
                              !asset.sharedWithMeera ? 'Private' : sharingPending(asset) ? 'Key pending'
                                : asset.isDraft ? 'Draft' : asset.encryptionVersion !== null
                                ? 'Key wrapped' : `Shared with ${beneficiaryFirstName}`
                            }
                          />
                          <span className="font-caption text-caption uppercase text-ink-secondary tabular-nums w-16 text-right">
                            {asset.updated}
                          </span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Right: Sticky Detail Panel (4 cols) */}
          {selectedAsset && (
            <aside
              aria-label="Asset details"
              className="lg:col-span-4 lg:sticky lg:top-[104px] bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-lg"
            >
              <div>
                <span className="font-caption text-caption uppercase text-ink-secondary">
                  {selectedAsset.category}
                </span>
                <h2 className="font-title text-card-title text-ink mt-1 break-words">
                  {selectedAsset.title}
                </h2>
                <p className="font-body text-body text-ink-secondary mt-3 whitespace-pre-wrap break-words">
                  {readable
                    ? selectedAsset.description || 'No description added yet.'
                    : status !== 'unlocked' ? 'Unlock your vault to view encrypted details.'
                    : selectedAsset.metadataState === 'invalid' ? 'These encrypted details could not be verified.'
                    : 'Decrypting details…'}
                </p>
              </div>

              {selectedAsset.file && (
                <div className="p-3.5 rounded-control bg-sunken border border-border flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Paperclip className="w-4 h-4 text-ink-secondary shrink-0" strokeWidth={1.75} />
                    <span className="font-label text-label text-ink truncate">
                      {selectedAsset.file.name}
                    </span>
                  </div>
                  <span className="font-caption text-caption text-ink-secondary tabular-nums shrink-0">
                    {selectedAsset.file.size}
                  </span>
                </div>
              )}

              {readable && <div>
                <span className="font-caption text-caption uppercase text-ink-secondary block mb-1.5">
                  Continuity note
                </span>
                <p className="font-body text-body text-ink-secondary whitespace-pre-wrap break-words">
                  {selectedAsset.note || 'No instruction note added.'}
                </p>
              </div>}

              <div className="pt-4 border-t border-border flex flex-col gap-3">
                {selectedAsset.encryptionVersion !== null ? (
                  <p className="font-body text-label text-ink-secondary">
                    {sharingPending(selectedAsset)
                      ? 'Only you can decrypt this asset. Beneficiary sharing is pending key synchronization.'
                      : selectedAsset.releaseSynced
                      ? 'Beneficiary recovery key is sealed for conditional release. Only a finalized on-chain recovery can unlock it.'
                      : selectedAsset.encrypted?.envelope.beneficiary
                      ? 'Beneficiary key wrapping is present. Recovery is unavailable.'
                      : 'Only you can decrypt this asset.'} Read only.
                  </p>
                ) : <div className="flex items-baseline justify-between gap-3">
                  <p className="font-body text-body text-ink-secondary text-pretty">
                    Shared with {beneficiaryFirstName} after a recovery:
                  </p>
                  <span className="font-body text-body-medium text-ink shrink-0">
                    {selectedAsset.isDraft ? 'Draft' : selectedAsset.sharedWithMeera ? 'Yes' : 'No'}
                  </span>
                </div>}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <StatusPill
                    tone="sunken"
                    label={storageLabel(selectedAsset)}
                  />
                  <span className="font-caption text-caption uppercase text-ink-secondary tabular-nums">
                    Updated {selectedAsset.updated}
                  </span>
                </div>
                {selectedAsset.sharedWithMeera && selectedAsset.beneficiaryLabel && (
                  <p className="font-body text-caption text-ink-secondary">
                    Beneficiary display label: <span className="text-ink">{selectedAsset.beneficiaryLabel}</span>
                  </p>
                )}
              </div>

              {selectedAsset.encryptionVersion === 1 && selectedAsset.storage === 'encrypted_ipfs' && (
                <AssetDownloadAction key={selectedAsset.id} assetId={selectedAsset.id} />
              )}
              {selectedAsset.encryptionVersion === null && <footer className="pt-4 border-t border-border flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => navigate(`/vault/new?edit=${encodeURIComponent(selectedAsset.id)}`)}
                  className="min-h-[44px] px-4 py-2 rounded-control border border-ink text-ink bg-surface font-label text-label inline-flex items-center gap-2 hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
                >
                  <Pencil className="w-4 h-4" strokeWidth={1.75} />
                  <span>Edit</span>
                </button>

                <button
                  type="button"
                  onClick={() => deleteAsset(selectedAsset.id)}
                  className="min-h-[44px] px-3 py-2 rounded-control text-ink font-label text-label inline-flex items-center gap-1.5 hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
                >
                  <Trash2 className="w-4 h-4 text-clay" strokeWidth={1.75} />
                  <span>Delete</span>
                </button>
              </footer>}
            </aside>
          )}
        </section>
      </div>
    </AppShell>
  );
}
