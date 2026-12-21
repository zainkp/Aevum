import { Download, Lock } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { DownloadStage } from '../context/assetDownload';
import { useEncryption } from '../context/EncryptionContext';

export function AssetDownloadAction({ assetId }: { assetId: string }) {
  const { status, downloadAsset, requestPassphrase } = useEncryption();
  const active = useRef<AbortController | null>(null);
  const [stage, setStage] = useState<DownloadStage | null>(null);
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => {
    setStage(null);
    setError(null);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [assetId, downloadAsset, status]);

  async function start() {
    if (status === 'locked') {
      requestPassphrase();
      return;
    }
    if (status !== 'unlocked' || !downloadAsset || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setError(null);
    try {
      await downloadAsset(assetId, controller.signal, setStage);
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure instanceof Error ? failure.message : 'Could not download this file. Try again.');
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        setStage(null);
      }
    }
  }

  if (status !== 'locked' && status !== 'unlocked') return null;
  const Icon = status === 'locked' ? Lock : Download;
  return (
    <div className="pt-4 border-t border-border">
      <button
        type="button"
        disabled={!!stage || (status === 'unlocked' && !downloadAsset)}
        onClick={() => void start()}
        className="min-h-[44px] px-4 py-2 rounded-control border border-ink text-ink bg-surface font-label text-label inline-flex items-center gap-2 hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60"
      >
        <Icon className="w-4 h-4" aria-hidden="true" />
        <span aria-live="polite">{stage ?? (status === 'locked' ? 'Unlock to download' : 'Download file')}</span>
      </button>
      {error && <p role="alert" className="mt-2 font-body text-label text-clay">{error}</p>}
    </div>
  );
}
