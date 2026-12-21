import { useLayoutEffect, useRef } from 'react';
import { watchEnrollmentWallet } from '../services/enrollmentWallet';
import { getInjectedProvider } from '../services/injectedWallet';

export function useEnrollmentOperation(onWalletChange: () => void) {
  const provider = getInjectedProvider();
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(false);

  useLayoutEffect(() => {
    mounted.current = true;
    const stop = provider && watchEnrollmentWallet(provider, () => {
      active.current?.abort();
      onWalletChange();
    });
    return () => {
      mounted.current = false;
      active.current?.abort();
      stop?.();
    };
  }, [provider, onWalletChange]);

  function begin() {
    if (!provider) throw new Error('Install MetaMask or another browser wallet to continue.');
    if (!provider.on || !provider.removeListener) throw new Error('Use a browser wallet that supports account and network change events.');
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const isCurrent = () => mounted.current && !controller.signal.aborted && provider === getInjectedProvider();
    const check = () => {
      if (!isCurrent()) throw new Error('The wallet or network changed.');
    };
    check();
    return { provider, isCurrent, check, signal: controller.signal };
  }

  return { provider, begin, mounted };
}
