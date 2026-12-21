import { generateReleaseKeyFile } from './keyStore.ts';

async function main() {
  const outArgIndex = process.argv.indexOf('--out');
  const filePath =
    (outArgIndex >= 0 ? process.argv[outArgIndex + 1] : undefined) ||
    process.env.AEVUM_RELEASE_PRIVATE_KEY_FILE;
  if (!filePath) {
    throw new Error('Pass --out <path-outside-repo> or set AEVUM_RELEASE_PRIVATE_KEY_FILE.');
  }
  const keyId = process.env.AEVUM_RELEASE_KEY_ID?.trim() || 'local-demo-v1';
  const result = await generateReleaseKeyFile(filePath, keyId);
  console.log(
    JSON.stringify(
      {
        status: 'generated',
        filePath: result.filePath,
        releaseKeyId: result.releaseKeyId,
        releaseKeyFingerprint: result.releaseKeyFingerprint,
        algorithm: result.algorithm,
        publicKeySpki: result.publicKeySpki,
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Key generation failed.');
  process.exitCode = 1;
});
