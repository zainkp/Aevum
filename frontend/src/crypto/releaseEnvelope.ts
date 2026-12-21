import {
  canonicalEnvelopeHash,
  normalizeReleaseContext,
  outerKeyWrapLabel,
  parseSealedEnvelope,
  RELEASE_ENVELOPE_VERSION,
  RELEASE_KEY_ALGORITHM,
  RELEASE_OUTER_ALGORITHM,
  sealedEnvelopeAad,
  type ReleaseContext,
  type SealedEnvelopePayload,
} from '../../../shared/releaseContract.mts';
import { verifyOwnerAssetAuthentication } from './assetEncryption.ts';
import { importBeneficiaryPublicKey, publicKeyFingerprint, RSA_ALGORITHM } from './beneficiaryKeys.ts';
import { decodeBase64, decodeUtf8, encodeBase64, encodeUtf8, randomBytes, toUint8Array } from './encoding.ts';
import { addBeneficiaryWrapping, unwrapBeneficiaryRecipient } from './envelope.ts';
import type { AssetContext, EncryptedAsset } from './types.ts';
import { check, fields } from './validation.ts';

export async function importReleasePublicKey(spki: string, expectedFingerprint: string): Promise<CryptoKey> {
  const key = await importBeneficiaryPublicKey(spki);
  check((await publicKeyFingerprint(key)) === expectedFingerprint);
  return key;
}

/**
 * Seal a beneficiary-wrapped DEK under a fresh outer release key in memory.
 * Returns only the doubly-protected envelope; the raw beneficiary DEK wrapping never leaves memory.
 */
export async function sealBeneficiaryDekForRelease(
  kek: CryptoKey,
  assetContext: AssetContext,
  asset: Pick<EncryptedAsset, 'envelope' | 'metadata' | 'file'>,
  beneficiaryPublicKey: CryptoKey,
  releasePublicKey: CryptoKey,
  releaseContext: ReleaseContext
): Promise<{ sealedEnvelope: SealedEnvelopePayload; envelopeHash: string }> {
  const context = normalizeReleaseContext(releaseContext);
  check(context.vaultId === assetContext.vaultId.toLowerCase());
  check(context.assetId === assetContext.assetId.toLowerCase());
  check((await publicKeyFingerprint(beneficiaryPublicKey)) === context.publicKeyFingerprint);
  check((await publicKeyFingerprint(releasePublicKey)) === context.releaseKeyFingerprint);

  const verifiedOwnerEnvelope = await verifyOwnerAssetAuthentication(kek, assetContext, asset);
  const rewrapped = await addBeneficiaryWrapping(kek, verifiedOwnerEnvelope, beneficiaryPublicKey);
  check(rewrapped.beneficiary && rewrapped.beneficiary.publicKeyFingerprint === context.publicKeyFingerprint);

  const innerBytes = encodeUtf8(JSON.stringify(rewrapped.beneficiary));
  const outerKey = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt']
  );
  try {
    const iv = randomBytes(12);
    const sealedCiphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: sealedEnvelopeAad(context), tagLength: 128 },
      outerKey,
      innerBytes
    );
    const wrappedOuterKey = await crypto.subtle.wrapKey(
      'raw',
      outerKey,
      releasePublicKey,
      { name: 'RSA-OAEP', label: outerKeyWrapLabel(context) }
    );
    const sealedEnvelope = parseSealedEnvelope({
      version: RELEASE_ENVELOPE_VERSION,
      outerAlgorithm: RELEASE_KEY_ALGORITHM,
      innerAlgorithm: RELEASE_OUTER_ALGORITHM,
      iv: encodeBase64(iv),
      sealedBeneficiaryDek: encodeBase64(toUint8Array(sealedCiphertext)),
      wrappedOuterKey: encodeBase64(toUint8Array(wrappedOuterKey)),
    });
    return {
      sealedEnvelope,
      envelopeHash: canonicalEnvelopeHash(sealedEnvelope, context),
    };
  } finally {
    innerBytes.fill(0);
  }
}

/** Open a released outer envelope using the released outer key and local beneficiary private key. */
export async function openReleasedBeneficiaryEnvelope(
  beneficiaryPrivateKey: CryptoKey,
  outerKeyBase64: string,
  sealed: SealedEnvelopePayload,
  releaseContext: ReleaseContext
): Promise<CryptoKey> {
  const context = normalizeReleaseContext(releaseContext);
  const envelope = parseSealedEnvelope(sealed);
  const outerKeyBytes = decodeBase64(outerKeyBase64);
  check(outerKeyBytes.byteLength === 32);
  let innerBytes: Uint8Array<ArrayBuffer> | undefined;
  try {
    const outerKey = await crypto.subtle.importKey(
      'raw',
      outerKeyBytes,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    const iv = decodeBase64(envelope.iv);
    const ciphertext = decodeBase64(envelope.sealedBeneficiaryDek);
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: sealedEnvelopeAad(context), tagLength: 128 },
      outerKey,
      ciphertext
    );
    innerBytes = toUint8Array(plaintext);
    const parsed = JSON.parse(decodeUtf8(innerBytes)) as unknown;
    const recipient = fields(parsed, 'algorithm', 'wrappedDek', 'publicKeyFingerprint');
    check(recipient.algorithm === RSA_ALGORITHM);
    check(recipient.publicKeyFingerprint === context.publicKeyFingerprint);
    return await unwrapBeneficiaryRecipient(beneficiaryPrivateKey, {
      algorithm: RSA_ALGORITHM,
      wrappedDek: String(recipient.wrappedDek),
      publicKeyFingerprint: String(recipient.publicKeyFingerprint),
    });
  } finally {
    outerKeyBytes.fill(0);
    innerBytes?.fill(0);
  }
}
