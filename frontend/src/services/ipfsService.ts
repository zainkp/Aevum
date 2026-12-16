import { supabase, SUPABASE_CONFIG_ERROR_MESSAGE } from '../lib/supabase';
import {
  parseSignedUpload,
  parseUploadRequest,
  type SignedUpload,
  type SignedUploadRequest,
} from '../../../supabase/functions/_shared/uploadContract.mts';

export type { SignedUpload, SignedUploadRequest };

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
export async function requestSignedUploadUrl(input: SignedUploadRequest): Promise<SignedUpload> {
  const body = parseUploadRequest(input);
  if (!body) throw authorizationError(400);
  if (!supabase) throw new Error(SUPABASE_CONFIG_ERROR_MESSAGE);

  let result;
  try {
    result = await supabase.functions.invoke<unknown>('pinata-signed-upload', {
      body: { ...body },
      timeout: 20_000,
    });
  } catch {
    throw authorizationError();
  }
  if (result.error) throw authorizationError(result.response?.status);

  const grant = parseSignedUpload(result.data, Date.now());
  if (!grant) throw new Error('Upload authorization is invalid or expired. Try again.');
  return grant;
}
