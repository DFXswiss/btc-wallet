import React, { createContext, PropsWithChildren, useContext, useMemo } from 'react';
import { BlueStorageContext } from '../blue_modules/storage-context';
import { useAuth } from '../api/dfx/hooks/auth.hook';
import { AbstractWallet } from '../class';
import { reportError } from '../helpers/errors';
import { navigate, navigationRef } from '../NavigationService';
import { BIP322_INCOMPLETE_PSBT, consumeBip322PendingSession, newBip322SessionId, registerBip322PendingSession } from '../class/bip322';

let activeBip322SessionId: string | null = null;

interface WalletInterface {
  wallet?: AbstractWallet
  walletID?: string;
  address?: string;
  signMessage: (message: string, address: string) => Promise<string>;
  getOwnershipProof: () => Promise<string>;
}

const WalletContext = createContext<WalletInterface>(undefined as any);

export function useWalletContext(): WalletInterface {
  return useContext(WalletContext);
}

export function WalletContextProvider(props: PropsWithChildren<any>): React.JSX.Element {
  const { wallets, walletsInitialized, saveToDisk } = useContext(BlueStorageContext);
  const { getSignMessage } = useAuth();

  function getAddress(): string | undefined {
    const wallet = wallets?.[0];
    if (!wallet) return undefined;
    if (wallet.type.startsWith('HD')) {
      return wallet._getExternalAddressByIndex?.(0);
    } else {
      return wallet.getAddress?.();
    }
  }

  const getOwnershipProof = async (): Promise<string> => {
    const wallet = wallets?.[0];
    if (!wallet) return '';

    if (!wallet.addressOwnershipProof) {
      const mainAddress = getAddress();
      const m = getSignMessage(mainAddress as string);
      const proof = await wallet.signMessage(m, mainAddress);
      wallet.addressOwnershipProof = proof;
      await saveToDisk();
    }

    return wallet.addressOwnershipProof
  }

  const context: WalletInterface = useMemo(() => {
    return {
      wallet: wallets?.[0],
      walletID: wallets?.[0]?.getID?.(),
      address: getAddress(),
      signMessage: async (message: string, address: string): Promise<string> => {
        const wallet = wallets?.[0];
        try {
          return await wallet?.signMessage(message, address);
        } catch (e: any) {
          // Only the BIP-322 co-signing hand-off (error code BIP322_INCOMPLETE_PSBT) leaves the develop path.
          // Nothing reachable throws that code yet: MultisigHDWallet.signMessage is the inherited one, and
          // signMessageBip322() has no caller. Every other error is reported and rethrown as before.
          if (e?.code !== BIP322_INCOMPLETE_PSBT) {
            reportError('signMessage failed', e);
            throw e;
          }
          if (!navigationRef.current) {
            throw new Error('Cannot complete BIP-322 signing: navigation not ready');
          }
          if (activeBip322SessionId) {
            const previous = consumeBip322PendingSession(activeBip322SessionId);
            if (previous) previous.reject(new Error('Superseded by a new BIP-322 signing request'));
          }
          return await new Promise<string>((resolve, reject) => {
            const sessionId = newBip322SessionId();
            activeBip322SessionId = sessionId;
            const release = () => {
              if (activeBip322SessionId === sessionId) activeBip322SessionId = null;
            };
            registerBip322PendingSession(
              sessionId,
              (sig: string) => {
                release();
                resolve(sig);
              },
              (err: Error) => {
                release();
                reject(err);
              },
            );
            navigate('SendDetailsRoot', {
              screen: 'PsbtMultisig',
              params: {
                walletID: wallet.getID(),
                psbtBase64: e.psbtBase64,
                bip322SessionId: sessionId,
              },
            });
          });
        }
      },
      getOwnershipProof
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallets, walletsInitialized]);

  return <WalletContext.Provider value={context}>{props.children}</WalletContext.Provider>;
}
