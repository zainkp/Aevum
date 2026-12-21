import { fileExtension } from './assetContent.ts';

export function downloadFilename(name: string, mimeType: string): string {
  const extension = fileExtension(name, mimeType);
  if (!extension) throw new Error('Unsupported file type.');
  const stem = name.slice(0, -extension.length - 1)
    .replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '_')
    .replace(/^[. ]+|[. ]+$/g, '');
  const safeStem = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(stem) ? '_' + stem : stem;
  const encoder = new TextEncoder();
  let basename = '';
  let remaining = 240;
  for (const character of safeStem) {
    remaining -= encoder.encode(character).length;
    if (remaining < 0) break;
    basename += character;
  }
  return (basename.replace(/[. ]+$/g, '') || 'download') + '.' + extension;
}

export function saveBrowserDownload(blob: Blob, name: string, checkSession: () => void) {
  checkSession();
  const anchor = document.createElement('a');
  const url = URL.createObjectURL(blob);
  let started = false;
  try {
    anchor.href = url;
    anchor.download = name;
    anchor.hidden = true;
    document.body.append(anchor);
    checkSession();
    anchor.click();
    started = true;
  } finally {
    anchor.remove();
    // Let the browser consume the Blob URL before revoking a dispatched download.
    if (started) setTimeout(() => URL.revokeObjectURL(url), 30_000);
    else URL.revokeObjectURL(url);
  }
}
