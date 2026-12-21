import { createServer } from 'node:http';
import { createJsonRpcCaller } from './chainVerifier.ts';
import { loadReleaseKeyFromFile, loadReleaseKeyFromPem } from './keyStore.ts';
import { createReleaseHttpHandler } from './httpHandler.ts';
import { createReleaseService } from './releaseService.ts';
import { LocalReleaseStore } from './releaseStore.ts';

async function main() {
  const keyId = process.env.AEVUM_RELEASE_KEY_ID?.trim() || 'local-demo-v1';
  const keyFile = process.env.AEVUM_RELEASE_PRIVATE_KEY_FILE?.trim();
  const keyPem = process.env.AEVUM_RELEASE_PRIVATE_KEY_PEM?.trim();
  if (!keyFile && !keyPem) {
    throw new Error('Set AEVUM_RELEASE_PRIVATE_KEY_FILE (outside the repository) or AEVUM_RELEASE_PRIVATE_KEY_PEM.');
  }

  const keyMaterial = keyFile
    ? await loadReleaseKeyFromFile(keyFile, keyId)
    : await loadReleaseKeyFromPem(keyPem!, keyId);

  const rpcUrl = process.env.AEVUM_HARDHAT_RPC_URL?.trim() || 'http://127.0.0.1:8545';
  const storeFile = process.env.AEVUM_RELEASE_STORE_FILE?.trim() || undefined;
  const confirmationsRequired = Number(process.env.AEVUM_RELEASE_CONFIRMATIONS || '3');
  const port = Number(process.env.AEVUM_RELEASE_PORT || '8787');
  const host = process.env.AEVUM_RELEASE_HOST?.trim() || '127.0.0.1';
  const allowedOrigins = (process.env.AEVUM_RELEASE_ALLOWED_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  const store = new LocalReleaseStore(storeFile);
  const rpc = createJsonRpcCaller(rpcUrl);
  const service = createReleaseService({
    keyMaterial,
    store,
    rpc,
    confirmationsRequired,
    contractAddress: process.env.AEVUM_VAULT_CONTRACT_ADDRESS?.trim() || undefined,
    chainId: process.env.AEVUM_CHAIN_ID ? Number(process.env.AEVUM_CHAIN_ID) : undefined,
  });

  const server = createServer(createReleaseHttpHandler(service, allowedOrigins));
  server.listen(port, host, () => {
    const desc = service.getPublicDescriptor();
    console.log(
      JSON.stringify({
        status: 'listening',
        url: `http://${host}:${port}`,
        chainId: desc.chainId,
        contractAddress: desc.contractAddress,
        confirmationsRequired: desc.confirmationsRequired,
        releaseKeyId: desc.releaseKeyId,
        releaseKeyFingerprint: desc.releaseKeyFingerprint,
      })
    );
  });
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Failed to start release service.');
  process.exitCode = 1;
});
