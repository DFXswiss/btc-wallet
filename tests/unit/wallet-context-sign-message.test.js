import React from 'react';
import { act, render } from '@testing-library/react-native';

const mockReportError = jest.fn();
const mockNavigate = jest.fn();
const mockNavigationRef = { current: {} };

jest.mock('../../helpers/errors', () => ({ reportError: (...args) => mockReportError(...args) }));
jest.mock('../../NavigationService', () => ({
  navigate: (...args) => mockNavigate(...args),
  navigationRef: mockNavigationRef,
}));
jest.mock('../../api/dfx/hooks/auth.hook', () => ({
  useAuth: () => ({ getSignMessage: address => `sign ${address}` }),
}));
jest.mock('../../blue_modules/storage-context', () => {
  const ReactModule = require('react');
  return { BlueStorageContext: ReactModule.createContext({}) };
});

const { BlueStorageContext } = require('../../blue_modules/storage-context');
const { WalletContextProvider, useWalletContext } = require('../../contexts/wallet.context');
const { BIP322_INCOMPLETE_PSBT, consumeBip322PendingSession } = require('../../class/bip322');

const renderContext = wallets => {
  let context;
  const Probe = () => {
    context = useWalletContext();
    return null;
  };
  render(
    <BlueStorageContext.Provider value={{ wallets, walletsInitialized: true, saveToDisk: jest.fn() }}>
      <WalletContextProvider>
        <Probe />
      </WalletContextProvider>
    </BlueStorageContext.Provider>,
  );
  return context;
};

const makeWallet = signMessage => ({
  type: 'HDsegwitBech32',
  getID: () => 'wallet-1',
  _getExternalAddressByIndex: () => 'bc1qmain',
  signMessage: jest.fn(signMessage),
});

beforeEach(() => {
  jest.clearAllMocks();
  mockNavigationRef.current = {};
});

describe('wallet context signMessage, paths that exist on develop', () => {
  it('returns the wallet signature', async () => {
    const wallet = makeWallet(() => 'sig');
    const context = renderContext([wallet]);

    await expect(context.signMessage('m', 'bc1qmain')).resolves.toBe('sig');
    expect(wallet.signMessage).toHaveBeenCalledWith('m', 'bc1qmain');
    expect(mockReportError).not.toHaveBeenCalled();
  });

  it('resolves undefined without wallets', async () => {
    await expect(renderContext(undefined).signMessage('m', 'a')).resolves.toBeUndefined();
    await expect(renderContext([]).signMessage('m', 'a')).resolves.toBeUndefined();
  });

  it('reports and rethrows every error that is not the BIP-322 hand-off, without navigating', async () => {
    const error = Object.assign(new Error('Invalid address'), { code: 'OTHER' });
    const context = renderContext([
      makeWallet(() => {
        throw error;
      }),
    ]);

    await expect(context.signMessage('m', 'a')).rejects.toBe(error);
    expect(mockReportError).toHaveBeenCalledWith('signMessage failed', error);
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('reports and rethrows a falsy error as before', async () => {
    const context = renderContext([
      makeWallet(() => {
        // eslint-disable-next-line no-throw-literal
        throw undefined;
      }),
    ]);

    await expect(context.signMessage('m', 'a')).rejects.toBeUndefined();
    expect(mockReportError).toHaveBeenCalledWith('signMessage failed', undefined);
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});

describe('wallet context signMessage, BIP-322 co-signing hand-off (not reachable yet)', () => {
  const incomplete = () => Object.assign(new Error('incomplete'), { code: BIP322_INCOMPLETE_PSBT, psbtBase64: 'cHNidP8=' });

  it('opens PsbtMultisig with a session id and resolves with the co-signed signature', async () => {
    const context = renderContext([
      makeWallet(() => {
        throw incomplete();
      }),
    ]);

    let result;
    await act(async () => {
      result = context.signMessage('m', 'a');
      await Promise.resolve();
    });
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    const [name, { screen, params }] = mockNavigate.mock.calls[0];
    expect(name).toBe('SendDetailsRoot');
    expect(screen).toBe('PsbtMultisig');
    expect(params).toEqual({ walletID: 'wallet-1', psbtBase64: 'cHNidP8=', bip322SessionId: expect.any(String) });
    expect(mockReportError).not.toHaveBeenCalled();

    consumeBip322PendingSession(params.bip322SessionId).resolve('bip322-sig');
    await expect(result).resolves.toBe('bip322-sig');
  });

  it('fails without navigation', async () => {
    mockNavigationRef.current = null;
    const context = renderContext([
      makeWallet(() => {
        throw incomplete();
      }),
    ]);

    await expect(context.signMessage('m', 'a')).rejects.toThrow('navigation not ready');
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
