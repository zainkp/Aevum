import {
  AlertCircle,
  ArrowLeft,
  FileText,
  Info,
  ShieldCheck,
  UploadCloud,
} from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { StatusPill } from '../components/StatusPill';
import { ASSET_CATEGORIES, ASSET_CATEGORY_MAP } from '../config/assetCategories';
import { useVault } from '../context/VaultContext';
import { VaultEncryptionControls } from '../components/VaultEncryptionControls';
import { useEncryption } from '../context/EncryptionContext';
import { AssetSaveError, type SaveStage } from '../context/assetCreation';
import { fileError, formatBytes } from '../services/assetContent';
import type { AssetCategory, VaultAsset } from '../types/aevum';

export function AddAssetPage() {
  const [searchParams] = useSearchParams();
  const { assets, loading, vaultId, vaultIdentityReady } = useVault();
  const { assetWriter } = useEncryption();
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
  if (!editId && !assetWriter) {
    return (
      <AppShell title="Add new asset">
        <div className="max-w-[952px] mx-auto flex flex-col gap-lg">
          <Link className="font-label text-label text-ink underline" to="/vault">Back to My Vault</Link>
          <VaultEncryptionControls />
          <p className="font-body text-body text-ink-secondary">
            Unlock your vault to create an encrypted asset or draft. Locking clears unsaved details and
            cancels pending saves. An upload already sent may remain on IPFS.
          </p>
        </div>
      </AppShell>
    );
  }
  return <AssetForm key={editId ?? vaultId} existingAsset={existingAsset} />;
}

function AssetForm({ existingAsset }: { existingAsset?: VaultAsset }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { beneficiary, updateAsset } = useVault();
  const { assetWriter } = useEncryption();
  const writer = existingAsset ? null : assetWriter;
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
  const [file, setFile] = useState<File>();
  const attachedFile = file ? { name: file.name, size: formatBytes(file.size) } : existingAsset?.file;
  const [saveError, setSaveError] = useState('');
  const [stage, setStage] = useState<SaveStage | null>(null);
  const [retry, setRetry] = useState(false);
  const saving = useRef(false);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      writer?.cancel();
    };
  }, [writer]);
  const [instruction, setInstruction] = useState(existingAsset?.note ?? '');
  const shareWithBeneficiary = existingAsset ? existingAsset.sharedWithMeera : true;
  const [beneficiaryLabel, setBeneficiaryLabel] = useState(existingAsset?.beneficiaryLabel ?? '');
  const [showTitleError, setShowTitleError] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const beneficiaryName = beneficiary?.name ?? 'your beneficiary';
  const beneficiaryFirstName = beneficiary ? beneficiaryName.split(' ')[0] : 'your beneficiary';
  const enrollmentComplete = Boolean(
    beneficiary?.walletAddress && beneficiary.hasRegisteredEncryptionKey
  );
  const selectedCategoryMeta = ASSET_CATEGORY_MAP[category];

  function chooseFile(files: FileList | null) {
    if (!files?.length || saving.current || retry) return;
    const problem = files.length > 1 ? 'Choose one file at a time.' : fileError(files[0]);
    setSaveError(problem ?? '');
    setFile(problem ? undefined : files[0]);
  }

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    chooseFile(event.target.files);
    event.target.value = '';
  };

  const drop = (event: DragEvent) => {
    event.preventDefault();
    if (mode === 'upload') chooseFile(event.dataTransfer.files);
  };

  const handleSave = async (isDraft: boolean) => {
    if (saving.current) return;
    if (!title.trim()) {
      setShowTitleError(true);
      return;
    }
    if (existingAsset) {
      updateAsset(existingAsset.id, {
        title: title.trim(), category, description: description.trim(),
        file: mode === 'upload' ? attachedFile : undefined,
        note: instruction.trim(), sharedWithMeera: existingAsset.sharedWithMeera,
        beneficiaryLabel: existingAsset.sharedWithMeera ? beneficiaryLabel.trim() : '',
        isDraft,
      });
      navigate('/vault');
      return;
    }
    if (!writer) return;
    saving.current = true;
    setSaveError('');
    try {
      const trimmedBeneficiaryLabel = beneficiaryLabel.trim();
      const result = await writer.save(retry ? null : {
        title, category, description, mode, file: mode === 'upload' ? file : undefined,
        note: instruction, shareWithBeneficiary: true,
        ...(trimmedBeneficiaryLabel ? { beneficiaryLabel: trimmedBeneficiaryLabel } : {}),
        isDraft,
      }, next => { if (mounted.current) setStage(next); });
      if (mounted.current) navigate('/vault', {
        state: {
          completed: true,
          activitySaved: result.activitySaved,
          releaseSynced: result.releaseSynced,
        },
      });
    } catch (error) {
      if (!mounted.current) return;
      setRetry(writer.hasPending());
      setSaveError(error instanceof AssetSaveError ? error.message : 'Could not save this asset. Check My Vault.');
      setStage(null);
      saving.current = false;
    }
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

        {(saveError || stage) && (
          <p role={saveError ? 'alert' : 'status'} className={`flex-1 min-w-[180px] font-body text-label ${saveError ? 'text-clay' : 'text-ink-secondary'}`}>
            {saveError || stage}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-md [&_button:disabled]:opacity-60">
          {!retry && <button disabled={!!stage}
            type="button"
            onClick={() => handleSave(true)}
            className="min-h-[44px] px-5 py-2.5 rounded-control border border-ink text-ink bg-surface font-label text-label hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
          >
            Save as draft
          </button>}

          <button
            type="button"
            disabled={!!stage}
            onClick={() => handleSave(false)}
            className="min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
          >
            {stage ? 'Saving…' : retry ? 'Retry saving' : 'Save asset'}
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
          <form aria-busy={!!stage} autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault();
              handleSave(false);
            }}
            className="w-full lg:w-[640px] shrink-0 flex flex-col gap-lg"
          >
            <fieldset disabled={!!stage || retry} className="min-w-0 flex flex-col gap-lg disabled:opacity-70">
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
              <div className="flex flex-col gap-md" onDragOver={event => event.preventDefault()} onDrop={drop}>
                <div
                  className="inline-flex p-1 rounded-control bg-sunken border border-border self-start"
                  role="tablist"
                  aria-label="Asset content type"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={mode === 'upload'}
                    onClick={() => { setMode('upload'); setSaveError(''); }}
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
                    onClick={() => { setMode('instruction'); setSaveError(''); }}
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
                        PDF, JPG, JPEG, PNG, TXT · UP TO 10 MiB
                      </p>
                    </button>
                  )
                ) : (
                  <textarea
                    aria-label="Instruction"
                    rows={4}
                    value={instruction}
                    onChange={(e) => setInstruction(e.target.value)}
                    placeholder={`Write clear continuity steps for ${beneficiaryFirstName} (references and instructions only—never private keys, seed phrases, or passwords)…`}
                    className="w-full px-3.5 py-2.5 rounded-control bg-surface border border-border font-body text-body text-ink placeholder:text-ink-tertiary focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30 resize-none"
                  />
                )}
              </div>
            </div>

            {/* Inheritance Card */}
            <div className="bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-md">
              <div className="flex items-start gap-3">
                <span className="w-9 h-9 rounded-control bg-sage-tint/70 text-sage-deep flex items-center justify-center shrink-0">
                  <ShieldCheck className="w-5 h-5" strokeWidth={1.75} />
                </span>
                <div className="min-w-0">
                  <h2 className="font-body text-card-title text-ink">
                    {existingAsset
                      ? existingAsset.sharedWithMeera
                        ? `Included for ${beneficiaryName} after recovery`
                        : 'Private legacy asset'
                      : 'Beneficiary inheritance'}
                  </h2>
                  <p className="font-body text-body text-ink-secondary mt-1 text-pretty">
                    {existingAsset
                      ? existingAsset.sharedWithMeera
                        ? 'This is a legacy, unencrypted entry. Its existing sharing preference is preserved.'
                        : 'This is a legacy, unencrypted private entry. Editing it will not change its sharing setting.'
                      : `Finalized assets become accessible to ${beneficiaryName} only after an authorized, finalized recovery. Drafts remain excluded from recovery until finalized.`}
                  </p>
                </div>
              </div>

              {!existingAsset && !enrollmentComplete && (
                <div
                  role="status"
                  className="p-3.5 rounded-control bg-amber-tint/40 border border-amber/40 flex items-start gap-2.5"
                >
                  <AlertCircle className="w-4 h-4 text-amber shrink-0 mt-0.5" strokeWidth={1.75} />
                  <p className="font-body text-label text-ink-secondary text-pretty">
                    {!beneficiary
                      ? 'Beneficiary enrollment pending. Add a beneficiary and complete key enrollment before conditional recovery keys can be synchronized. Until then, only you can decrypt this asset. '
                      : !beneficiary.walletAddress
                        ? `Beneficiary enrollment pending. Designate ${beneficiaryName}’s wallet and complete key enrollment before conditional recovery keys can be synchronized. Until then, only you can decrypt this asset. `
                        : `Beneficiary key enrollment pending. ${beneficiaryName} must complete recovery-kit verification and public key registration before conditional recovery keys can be synchronized. Until then, only you can decrypt this asset. `}
                    <Link
                      to="/beneficiaries"
                      className="font-label text-label text-ink underline underline-offset-4 hover:text-sage-deep"
                    >
                      Manage beneficiaries
                    </Link>
                  </p>
                </div>
              )}

              {shareWithBeneficiary && (
                <div className="flex flex-col gap-sm pt-2 border-t border-border/70">
                  <div className="flex items-baseline justify-between gap-2">
                    <label htmlFor="asset-beneficiary-label" className="font-label text-label text-ink">
                      Display label for beneficiary (optional)
                    </label>
                    <span className="font-caption text-caption text-ink-secondary tabular-nums">
                      {beneficiaryLabel.length} / 120
                    </span>
                  </div>
                  <input
                    id="asset-beneficiary-label"
                    type="text"
                    maxLength={120}
                    value={beneficiaryLabel}
                    onChange={(e) => setBeneficiaryLabel(e.target.value)}
                    placeholder={`e.g. ${category} item`}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-control bg-surface border border-border font-body text-body text-ink placeholder:text-ink-tertiary focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30"
                  />
                  <p className="font-body text-caption text-ink-secondary">
                    Optional unencrypted label shown on your beneficiary’s Inheritance page before recovery. Leave blank to show only the category.
                  </p>
                </div>
              )}

              <div className="pt-4 border-t border-border flex flex-wrap items-center justify-between gap-4">
                <StatusPill tone={existingAsset ? 'sunken' : 'sage'} label={existingAsset ? 'Legacy · Unencrypted' : 'Encrypted on this device'} />
                <span className="font-label text-label text-ink-secondary">
                  {existingAsset ? 'Edits to this legacy entry remain unencrypted.'
                    : 'Titles, descriptions, notes and file names are encrypted. Category, size and sharing preference remain visible.'}
                </span>
              </div>
            </div>
            </fieldset>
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
              {existingAsset ? 'Legacy attachments store the file name and size only.' : mode === 'upload'
                ? 'This device encrypts the file before uploading it to public IPFS. Anyone with the CID can retrieve the encrypted bytes.'
                : 'The encrypted instruction stays in your vault. No file is sent to IPFS.'}
            </p>
            <p className="font-body text-body text-ink-secondary text-pretty">
              {existingAsset ? 'Create a new asset to encrypt a file or instruction.'
                : 'Drafts follow the same storage rules. Encrypted entries are read only. Locking clears unsaved details.'}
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
