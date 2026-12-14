import {
  AlertCircle,
  ArrowLeft,
  FileText,
  Info,
  UploadCloud,
} from 'lucide-react';
import { useRef, useState, type ChangeEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { StatusPill } from '../components/StatusPill';
import { ASSET_CATEGORIES, ASSET_CATEGORY_MAP } from '../config/assetCategories';
import { useVault } from '../context/VaultContext';
import type { AssetAttachment, AssetCategory, VaultAsset } from '../types/aevum';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export function AddAssetPage() {
  const [searchParams] = useSearchParams();
  const { assets, loading, vaultIdentityReady } = useVault();
  const editId = searchParams.get('edit');
  const existingAsset = editId ? assets.find((a) => a.id === editId) : undefined;
  // Deep links must resolve to a legacy row before the editable form mounts.
  if (editId && (!vaultIdentityReady || existingAsset?.encryptionVersion !== null)) {
    const message = loading ? 'Loading asset…' : existingAsset
      ? 'Encrypted assets cannot be edited in this version.' : 'This asset is unavailable.';
    return (
      <AppShell title="Edit asset">
        <div className="max-w-[952px] mx-auto font-body text-body text-ink-secondary">
          <p>{message}</p>
          <Link className="inline-block mt-4 font-label text-label text-ink underline" to="/vault">Back to My Vault</Link>
        </div>
      </AppShell>
    );
  }
  return <AssetForm key={editId} existingAsset={existingAsset} />;
}

function AssetForm({ existingAsset }: { existingAsset?: VaultAsset }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { beneficiary, intervalDays, graceDays, addAsset, updateAsset } = useVault();
  const paramCategory = searchParams.get('category') as AssetCategory | null;

  const initialCategory: AssetCategory =
    existingAsset?.category ??
    (paramCategory && ASSET_CATEGORIES.some((c) => c.id === paramCategory)
      ? paramCategory
      : ASSET_CATEGORIES[0].id);

  const [title, setTitle] = useState(existingAsset?.title ?? '');
  const [category, setCategory] = useState<AssetCategory>(initialCategory);
  const [description, setDescription] = useState(existingAsset?.description ?? '');
  const [mode, setMode] = useState<'upload' | 'instruction'>(
    existingAsset && !existingAsset.file && existingAsset.note ? 'instruction' : 'upload'
  );
  const [attachedFile, setAttachedFile] = useState<AssetAttachment | undefined>(
    existingAsset?.file
  );
  const [instruction, setInstruction] = useState(existingAsset?.note ?? '');
  const [shareWithMeera, setShareWithMeera] = useState(
    existingAsset ? existingAsset.sharedWithMeera : true
  );
  const [showTitleError, setShowTitleError] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const beneficiaryName = beneficiary?.name ?? 'your beneficiary';
  const beneficiaryFirstName = beneficiary ? beneficiaryName.split(' ')[0] : 'your beneficiary';
  const selectedCategoryMeta = ASSET_CATEGORY_MAP[category];

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setAttachedFile({
      name: file.name,
      size: formatBytes(file.size),
    });
  };

  const handleSave = (isDraft: boolean) => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setShowTitleError(true);
      return;
    }

    if (existingAsset) {
      updateAsset(existingAsset.id, {
        title: trimmedTitle,
        category,
        description: description.trim(),
        file: mode === 'upload' ? attachedFile : undefined,
        note: instruction.trim(),
        sharedWithMeera: shareWithMeera,
        isDraft,
      });
    } else {
      addAsset({
        title: trimmedTitle,
        category,
        description: description.trim(),
        file: mode === 'upload' ? attachedFile : undefined,
        note: instruction.trim(),
        sharedWithMeera: shareWithMeera,
        isDraft,
      });
    }

    navigate('/vault');
  };

  const pageTitle = existingAsset ? 'Edit asset' : 'Add new asset';

  const footer = (
    <footer className="bg-canvas border-t border-border px-4 sm:px-8 lg:px-[56px] py-5">
      <div className="max-w-[952px] mx-auto flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={() => navigate('/vault')}
          className="min-h-[44px] px-3 py-2 rounded-control font-label text-label text-ink-secondary hover:text-ink transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
        >
          Cancel
        </button>

        <div className="flex flex-wrap items-center gap-md">
          <button
            type="button"
            onClick={() => handleSave(true)}
            className="min-h-[44px] px-5 py-2.5 rounded-control border border-ink text-ink bg-surface font-label text-label hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
          >
            Save as draft
          </button>

          <button
            type="button"
            onClick={() => handleSave(false)}
            className="min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
          >
            Save asset
          </button>
        </div>
      </div>
    </footer>
  );

  return (
    <AppShell
      title={pageTitle}
      footer={footer}
      mainClassName="px-4 sm:px-8 lg:px-[56px] pt-6 lg:pt-8 pb-10 lg:pb-[56px] flex-1"
    >
      <div className="max-w-[952px] mx-auto">
        <div className="mb-lg flex flex-wrap items-center justify-between gap-4">
          <Link
            to="/vault"
            className="inline-flex items-center gap-2 min-h-[44px] font-label text-label text-ink-secondary hover:text-ink transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-control pr-2"
          >
            <ArrowLeft className="w-4 h-4" strokeWidth={1.75} />
            <span>Back to My Vault</span>
          </Link>
        </div>

        <div className="flex flex-col lg:flex-row items-start gap-card">
          {/* 640px Form Column */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSave(false);
            }}
            className="w-full lg:w-[640px] shrink-0 flex flex-col gap-lg"
          >
            <div className="bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-lg">
              {/* Title Field */}
              <div className="flex flex-col gap-sm">
                <label htmlFor="asset-title" className="font-label text-label text-ink">
                  Title
                </label>
                <input
                  id="asset-title"
                  type="text"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    if (showTitleError && e.target.value.trim()) {
                      setShowTitleError(false);
                    }
                  }}
                  placeholder="e.g. Primary savings account reference"
                  aria-invalid={showTitleError ? 'true' : undefined}
                  aria-describedby={showTitleError ? 'asset-title-error' : undefined}
                  className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-control bg-surface border font-body text-body text-ink placeholder:text-ink-tertiary focus:outline-none focus:ring-2 ${
                    showTitleError
                      ? 'border-clay focus:border-clay focus:ring-clay/25'
                      : 'border-border focus:border-sage focus:ring-sage/30'
                  }`}
                />
                {showTitleError && (
                  <div id="asset-title-error" className="flex items-center gap-1.5 text-clay" role="alert">
                    <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                    <span className="font-label text-label">
                      Please enter a title for this asset.
                    </span>
                  </div>
                )}
              </div>

              {/* Category: Five Selectable Cards */}
              <div className="flex flex-col gap-sm">
                <span className="font-label text-label text-ink">Category</span>
                <div
                  className="grid grid-cols-1 sm:grid-cols-2 gap-md"
                  role="radiogroup"
                  aria-label="Asset category"
                >
                  {ASSET_CATEGORIES.map((cat) => {
                    const CatIcon = cat.icon;
                    const isSelected = category === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        onClick={() => setCategory(cat.id)}
                        className={`min-h-[56px] px-4 py-3 rounded-control border flex items-center gap-3 text-left font-label text-label transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage ${
                          isSelected
                            ? 'bg-sage-tint border-sage text-ink'
                            : 'bg-surface border-border text-ink-secondary hover:text-ink hover:bg-sunken/50'
                        }`}
                      >
                        <CatIcon
                          className={`w-[18px] h-[18px] shrink-0 ${
                            isSelected ? 'text-sage-deep' : 'text-ink-secondary'
                          }`}
                          strokeWidth={1.75}
                        />
                        <span className="leading-snug">{cat.id}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Description with 500-char counter */}
              <div className="flex flex-col gap-sm">
                <div className="flex items-baseline justify-between gap-2">
                  <label htmlFor="asset-desc" className="font-label text-label text-ink">
                    Description
                  </label>
                  <span className="font-caption text-caption text-ink-secondary tabular-nums">
                    {description.length} / 500
                  </span>
                </div>
                <textarea
                  id="asset-desc"
                  rows={3}
                  maxLength={500}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Add helpful references, storage locations, or continuity context. Do not enter passwords, private keys, or seed phrases."
                  className="w-full px-3.5 py-2.5 rounded-control bg-surface border border-border font-body text-body text-ink placeholder:text-ink-tertiary focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30 resize-none"
                />
              </div>

              {/* Segmented Control: Upload a file | Write an instruction */}
              <div className="flex flex-col gap-md">
                <div
                  className="inline-flex p-1 rounded-control bg-sunken border border-border self-start"
                  role="tablist"
                  aria-label="Asset content type"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'upload'}
                    onClick={() => setMode('upload')}
                    className={`min-h-[36px] px-4 py-1.5 rounded-[8px] font-label text-label transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage ${
                      mode === 'upload'
                        ? 'bg-surface text-ink shadow-sm'
                        : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    Upload a file
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'instruction'}
                    onClick={() => setMode('instruction')}
                    className={`min-h-[36px] px-4 py-1.5 rounded-[8px] font-label text-label transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage ${
                      mode === 'instruction'
                        ? 'bg-surface text-ink shadow-sm'
                        : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    Write an instruction
                  </button>
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png,.txt"
                  onChange={handleFileChange}
                  className="sr-only"
                  aria-label="Choose a file to attach"
                />

                {mode === 'upload' ? (
                  attachedFile ? (
                    <div className="p-md rounded-card border border-border bg-sunken/60 flex items-center justify-between gap-4">
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="w-10 h-10 rounded-control bg-surface border border-border flex items-center justify-center text-sage-deep shrink-0">
                          <FileText className="w-5 h-5" strokeWidth={1.75} />
                        </span>
                        <div className="min-w-0">
                          <p className="font-body text-body-medium text-ink truncate">
                            {attachedFile.name}
                          </p>
                          <p className="font-caption text-caption text-ink-secondary tabular-nums">
                            {attachedFile.size} · Attached
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="min-h-[44px] px-3 font-label text-label text-ink-secondary hover:text-ink shrink-0"
                      >
                        Replace
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="w-full p-lg rounded-card border border-dashed border-border bg-canvas/50 flex flex-col items-center text-center gap-2 hover:border-ink/25 transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
                    >
                      <span className="w-10 h-10 rounded-full bg-sunken flex items-center justify-center text-ink-secondary">
                        <UploadCloud className="w-5 h-5" strokeWidth={1.75} />
                      </span>
                      <p className="font-body text-body-medium text-ink">
                        Drop a file here, or <span className="underline underline-offset-4">browse</span>
                      </p>
                      <p className="font-caption text-caption uppercase text-ink-secondary">
                        PDF, JPG, PNG, TXT · UP TO 10 MB
                      </p>
                    </button>
                  )
                ) : (
                  <textarea
                    rows={4}
                    value={instruction}
                    onChange={(e) => setInstruction(e.target.value)}
                    placeholder={`Write clear continuity steps for ${beneficiaryFirstName} (references and instructions only—never private keys, seed phrases, or passwords)…`}
                    className="w-full px-3.5 py-2.5 rounded-control bg-surface border border-border font-body text-body text-ink placeholder:text-ink-tertiary focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30 resize-none"
                  />
                )}
              </div>
            </div>

            {/* Sharing Card */}
            <div className="bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-md">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="font-body text-card-title text-ink">
                    Share with {beneficiaryName} after a recovery
                  </h2>
                  <p className="font-body text-body text-ink-secondary mt-1">
                    {beneficiary
                      ? `${beneficiaryFirstName} cannot see this asset while you are active.`
                      : 'No one else can see this asset while you are active.'}
                  </p>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={shareWithMeera}
                  aria-label={`Share with ${beneficiaryName} after a recovery`}
                  onClick={() => setShareWithMeera(!shareWithMeera)}
                  className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 ${
                    shareWithMeera ? 'bg-sage' : 'bg-border'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-surface shadow transition duration-state-change ease-state-change ${
                      shareWithMeera ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="pt-4 border-t border-border flex flex-wrap items-center justify-between gap-4">
                <StatusPill tone="sunken" label="Unencrypted entry" />
                <span className="font-label text-label text-ink-secondary">
                  This form saves metadata without encryption, even with a vault passphrase.
                </span>
              </div>
            </div>
          </form>

          {/* 280px Side Note */}
          <aside
            aria-label="Guidance"
            className="w-full lg:w-[280px] shrink-0 bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-md"
          >
            <div className="flex items-center gap-2">
              <Info className="w-4 h-4 text-sage-deep shrink-0" strokeWidth={1.75} />
              <h2 className="font-body text-body-medium text-ink whitespace-nowrap">
                What happens to this asset
              </h2>
            </div>
            <p className="font-body text-body text-ink-secondary text-pretty">
              Your entry stays private in your vault while you check in on schedule every {intervalDays} days.
            </p>
            <p className="font-body text-body text-ink-secondary text-pretty">
              If a check-in is missed, a {graceDays}-day grace period begins before anything shared is released to {beneficiaryFirstName}.
            </p>
            <div className="pt-3 border-t border-border">
              <span className="font-caption text-caption uppercase text-ink-secondary block mb-1">
                Category guidance
              </span>
              <p className="font-body text-label text-ink-secondary text-pretty">
                {selectedCategoryMeta.guidance}
              </p>
            </div>
          </aside>
        </div>
      </div>
    </AppShell>
  );
}
