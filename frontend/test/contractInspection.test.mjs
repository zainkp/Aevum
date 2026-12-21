import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Interface, Wallet, id } from 'ethers';
import { AEVUM_VAULT_ABI, AEVUM_VAULT_DEFAULT_ADDRESS } from '../src/contracts/aevumVault.ts';
import { inspectOnChainVaultState, isStaleOnChainStatus } from '../src/services/contractService.ts';

const abi = new Interface(AEVUM_VAULT_ABI);
const owner = Wallet.createRandom().address;
const beneficiary = Wallet.createRandom().address;
const onChainVaultId = id(crypto.randomUUID());

test('inspectOnChainVaultState reports verified snapshot when vault exists on current deployment', async () => {
  const provider = {
    async request({ method, params }) {
      if (method === 'eth_chainId') return '0x7a69';
      if (method === 'eth_call') {
        assert.equal(params[0].to.toLowerCase(), AEVUM_VAULT_DEFAULT_ADDRESS.toLowerCase());
        const { name } = abi.parseTransaction({ data: params[0].data });
        const result = {
          getVault: [[owner, 100n, false, beneficiary, 100n, 180n * 86400n, 30n * 86400n, 0n]],
          getVaultStatus: [0n],
          getDeadlines: [180n * 86400n + 100n, 210n * 86400n + 100n],
        };
        return abi.encodeFunctionResult(name, result[name]);
      }
      throw new Error(`Unexpected RPC ${method}`);
    },
  };

  const inspection = await inspectOnChainVaultState({
    onChainVaultId,
    chainId: 31337,
    savedContractAddress: AEVUM_VAULT_DEFAULT_ADDRESS,
    injected: provider,
  });

  assert.equal(inspection.status, 'verified');
  assert.equal(isStaleOnChainStatus(inspection.status), false);
  assert.equal(inspection.snapshot?.owner, owner);
  assert.equal(inspection.snapshot?.beneficiary, beneficiary);
  assert.equal(inspection.snapshot?.status, 'Active');
  assert.equal(inspection.message, null);
});

test('inspectOnChainVaultState classifies VaultNotFound as stale vault_not_found', async () => {
  const vaultNotFoundData = abi.encodeErrorResult('VaultNotFound', []);
  const provider = {
    async request({ method }) {
      if (method === 'eth_chainId') return '0x7a69';
      if (method === 'eth_call') {
        const err = new Error('execution reverted');
        err.data = vaultNotFoundData;
        throw err;
      }
      throw new Error(`Unexpected RPC ${method}`);
    },
  };

  const inspection = await inspectOnChainVaultState({
    onChainVaultId,
    chainId: 31337,
    savedContractAddress: AEVUM_VAULT_DEFAULT_ADDRESS,
    injected: provider,
  });

  assert.equal(inspection.status, 'vault_not_found');
  assert.equal(isStaleOnChainStatus(inspection.status), true);
  assert.equal(inspection.snapshot, null);
  assert.match(inspection.message ?? '', /not found on-chain/i);
});

test('inspectOnChainVaultState detects contract_mismatch and no_contract_code as stale', async () => {
  const otherAddress = Wallet.createRandom().address;
  const mismatchProvider = {
    async request({ method }) {
      if (method === 'eth_chainId') return '0x7a69';
      throw new Error(`Unexpected RPC ${method}`);
    },
  };

  const mismatch = await inspectOnChainVaultState({
    onChainVaultId,
    chainId: 31337,
    savedContractAddress: otherAddress,
    injected: mismatchProvider,
  });
  assert.equal(mismatch.status, 'contract_mismatch');
  assert.equal(isStaleOnChainStatus(mismatch.status), true);
  assert.equal(mismatch.configuredContractAddress, AEVUM_VAULT_DEFAULT_ADDRESS);

  const noCodeProvider = {
    async request({ method }) {
      if (method === 'eth_chainId') return '0x7a69';
      if (method === 'eth_call') return '0x';
      if (method === 'eth_getCode') return '0x';
      throw new Error(`Unexpected RPC ${method}`);
    },
  };

  const noCode = await inspectOnChainVaultState({
    onChainVaultId,
    chainId: 31337,
    savedContractAddress: AEVUM_VAULT_DEFAULT_ADDRESS,
    injected: noCodeProvider,
  });
  assert.equal(noCode.status, 'no_contract_code');
  assert.equal(isStaleOnChainStatus(noCode.status), true);
  assert.match(noCode.message ?? '', /No AevumVault contract bytecode/i);
});

test('inspectOnChainVaultState distinguishes wrong_network, no_provider, unsupported_network, and rpc errors', async () => {
  const noProvider = await inspectOnChainVaultState({
    onChainVaultId,
    chainId: 31337,
    injected: null,
  });
  assert.equal(noProvider.status, 'no_provider');
  assert.equal(isStaleOnChainStatus(noProvider.status), false);

  const unsupported = await inspectOnChainVaultState({
    onChainVaultId,
    chainId: 999999,
    injected: { request: async () => '0x1' },
  });
  assert.equal(unsupported.status, 'unsupported_network');

  const wrongNet = await inspectOnChainVaultState({
    onChainVaultId,
    chainId: 31337,
    injected: { request: async () => '0x1' },
  });
  assert.equal(wrongNet.status, 'wrong_network');
  assert.equal(wrongNet.activeChainId, 1);

  const rpcErr = await inspectOnChainVaultState({
    onChainVaultId,
    chainId: 31337,
    injected: {
      request: async ({ method }) => {
        if (method === 'eth_chainId') return '0x7a69';
        throw new Error('RPC connection refused');
      },
    },
  });
  assert.equal(rpcErr.status, 'error');
  assert.match(rpcErr.message ?? '', /RPC connection refused/);
});
