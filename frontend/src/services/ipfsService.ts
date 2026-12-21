import { supabase, SUPABASE_CONFIG_ERROR_MESSAGE } from '../lib/supabase';
import type { EncryptedFile } from '../crypto/types.ts';
import { readBytes } from '../crypto/validation.ts';
import { MAX_FILE_BYTES, TAG_BYTES } from '../persistence/cryptoPersistence.ts';
import { isFileCid } from './ipfsCid.ts';
import {
  parseSignedUpload,
  parseUploadRequest,
  type SignedUpload,
  type SignedUploadRequest,
} from '../../../supabase/functions/_shared/uploadContract.mts';

export type { SignedUpload, SignedUploadRequest };

export class RetrievalError extends Error {}

function gatewayOrigin(config: string | undefined): string {
  const url = config && /^https:\/\/[a-z0-9.:[\]-]+\/?$/i.test(config) ? URL.parse(config) : null;
  if (!url || url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
    throw new RetrievalError('The IPFS gateway is unavailable. Check the gateway configuration.');
  }
  return url.origin;
}

export async function retrieveEncryptedFile(
  cid: string, originalSize: number, signal: AbortSignal,
  gateway = import.meta.env?.VITE_PINATA_GATEWAY,
): Promise<Uint8Array<ArrayBuffer>> {
  signal.throwIfAborted();
  if (!isFileCid(cid) || !Number.isInteger(originalSize) || originalSize < 1 || originalSize > MAX_FILE_BYTES) {
    throw new RetrievalError('The encrypted file reference is invalid.');
  }
  const url = gatewayOrigin(gateway) + '/ipfs/' + cid;
  const expected = originalSize + TAG_BYTES;
  const timeout = AbortSignal.timeout(30_000);
  const requestSignal = AbortSignal.any([signal, timeout]);
  const wrongLength = 'The encrypted file size does not match the vault record.';
  try {
    const response = await fetch(url, {
      method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      cache: 'no-store', signal: requestSignal,
    });
    const reader = response.body?.getReader();
    const cancel = () => { void reader?.cancel().catch(() => {}); };
    requestSignal.addEventListener('abort', cancel, { once: true });
    try {
      requestSignal.throwIfAborted();
      if (response.status !== 200 || response.redirected || !reader) {
        throw new RetrievalError('The encrypted file is unavailable from the IPFS gateway. Try again.');
      }
      const declared = response.headers.get('content-length');
      if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) !== expected)) {
        throw new RetrievalError(wrongLength);
      }
      const bytes = new Uint8Array(expected);
      let offset = 0;
      for (;;) {
        const { done, value } = await reader.read();
        requestSignal.throwIfAborted();
        if (done) break;
        if (value.byteLength > expected - offset) throw new RetrievalError(wrongLength);
        bytes.set(value, offset);
        offset += value.byteLength;
      }
      if (offset !== expected) throw new RetrievalError(wrongLength);
      return bytes;
    } finally {
      requestSignal.removeEventListener('abort', cancel);
      cancel();
      reader?.releaseLock();
    }
  } catch (error) {
    signal.throwIfAborted();
    if (timeout.aborted) throw new RetrievalError('File retrieval timed out. Try again.');
    if (error instanceof RetrievalError) throw error;
    throw new RetrievalError('Could not retrieve the encrypted file. Check your connection and try again.');
  }
}

function authorizationError(status?: number): Error {
  switch (status) {
    case 400:
    case 413:
    case 415:
      return new Error('Invalid upload authorization request.');
    case 401:
      return new Error('Sign in again to authorize an upload.');
    case 403:
    case 404:
      return new Error('Upload authorization is unavailable for this vault.');
    case 409:
      return new Error('Check your vault encryption settings before uploading.');
    case 429:
      return new Error('Too many upload requests. Try again in a minute.');
    case 504:
      return new Error('Upload authorization timed out. Try again.');
    default:
      return new Error('Could not authorize the upload. Try again later.');
  }
}

/** The returned URL grants temporary access. Keep it only for the current operation. */
export async function requestSignedUploadUrl(input: SignedUploadRequest, signal?: AbortSignal): Promise<SignedUpload> {
  signal?.throwIfAborted();
  const body = parseUploadRequest(input);
  if (!body) throw authorizationError(400);
  if (!supabase) throw new Error(SUPABASE_CONFIG_ERROR_MESSAGE);

  let result;
  try {
    result = await supabase.functions.invoke<unknown>('pinata-signed-upload', {
      body: { ...body },
      timeout: 20_000,
      signal,
    });
  } catch {
    throw authorizationError();
  }
  if (result.error) throw authorizationError(result.response?.status);

  signal?.throwIfAborted();
  const grant = parseSignedUpload(result.data, Date.now());
  if (!grant) throw new Error('Upload authorization is invalid or expired. Try again.');
  return grant;
}

export class UploadError extends Error {}

// The caller must supply the v1 output of encryptAsset, never an original File.
export async function uploadEncryptedFile(
  vaultId: string,
  file: EncryptedFile,
  signal: AbortSignal,
  checkSession: () => void
): Promise<string> {
  if (file.version !== 1 || !(file.ciphertext instanceof Uint8Array)) {
    throw new UploadError('Invalid encrypted file. Encrypt the file again.');
  }
  readBytes(file.iv, 12);
  const ciphertextSizeBytes = file.ciphertext.byteLength;
  const form = new FormData();
  const blob = new Blob([file.ciphertext], { type: 'application/octet-stream' });
  checkSession();
  let grant: SignedUpload;
  try {
    grant = await requestSignedUploadUrl({ vaultId, ciphertextSizeBytes }, signal);
  } catch (error) {
    signal.throwIfAborted();
    throw new UploadError(error instanceof Error ? error.message : 'Upload authorization failed.');
  }
  checkSession();
  signal.throwIfAborted();
  if (Date.parse(grant.expiresAt) <= Date.now()) {
    throw new UploadError('Upload authorization expired. Save again for a fresh authorization.');
  }
  form.append('file', blob, grant.uploadFileName);
  form.append('network', 'public');
  // Never retry a POST automatically. Even a failed response can follow a successful pin.
  const timeout = AbortSignal.timeout(90_000);
  const uncertain = 'The file may already be pinned. Retrying may create another pin.';
  try {
    const response = await fetch(grant.signedUploadUrl, {
      method: 'POST', body: form, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      cache: 'no-store', signal: AbortSignal.any([signal, timeout]),
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new UploadError('Upload authorization was rejected or expired. Save again for a fresh authorization.');
      }
      if (response.status === 429) throw new UploadError('Upload limit reached. Try again later.');
      if (response.status === 413) throw new UploadError('Upload size rejected. Check the selected file.');
      throw new UploadError('Upload failed. ' + uncertain);
    }
    const result = await response.json();
    const data = result?.data;
    if (!isFileCid(data?.cid) || data.size !== ciphertextSizeBytes ||
        (data.network !== undefined && data.network !== 'public') ||
        (data.number_of_files !== undefined && data.number_of_files !== 1)) {
      throw new UploadError('Could not verify the uploaded file. ' + uncertain);
    }
    signal.throwIfAborted();
    return data.cid;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof UploadError) throw error;
    throw new UploadError((timeout.aborted ? 'Upload timed out. ' : 'Could not confirm upload. ') + uncertain);
  }
}
