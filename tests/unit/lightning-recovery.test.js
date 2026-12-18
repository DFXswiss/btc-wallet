import React from 'react';
import { act, render } from '@testing-library/react-native';

const mockFindUser = jest.fn();
const mockCreateSparkWallet = jest.fn();
const mockOpenLightningLdsWallet = jest.fn();

jest.mock('../../api/lds/hooks/lds.hook', () => ({ useLds: () => ({ findUser: mockFindUser }) }));
jest.mock('../../api/spark/contexts/spark.context', () => ({
  useSparkContext: () => ({ createSparkWallet: mockCreateSparkWallet }),
}));
jest.mock('../../api/lds/lightning-lds-wallet-factory', () => ({
  openLightningLdsWallet: (...args) => mockOpenLightningLdsWallet(...args),
}));

const { useLightningRecovery } = require('../../hooks/lightningRecovery.hook');

function importedWallet(type = 'HDsegwitBech32') {
  return {
    type,
    getSecret: () => 'seed words',
    getPassphrase: () => 'pass',
    getID: () => 'imported',
    getLabel: () => 'On-chain',
    _getExternalAddressByIndex: () => 'bc1-seed words-pass',
    signMessage: (message, address) => `sig(${address})`,
  };
}

function mountHook() {
  let hook;
  const Probe = () => {
    hook = useLightningRecovery();
    return null;
  };
  render(<Probe />);
  return hook;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCreateSparkWallet.mockResolvedValue(null);
});

describe('useLightningRecovery addLightningWallet', () => {
  it('creates the Spark wallet from the given wallet without looking up a lightning.space account', async () => {
    const hook = mountHook();
    const wallet = importedWallet();
    await act(async () => {
      await hook.addLightningWallet(wallet);
    });

    expect(mockCreateSparkWallet).toHaveBeenCalledTimes(1);
    expect(mockCreateSparkWallet).toHaveBeenCalledWith(wallet);
    expect(mockFindUser).not.toHaveBeenCalled();
    expect(mockOpenLightningLdsWallet).not.toHaveBeenCalled();
  });

  it('creates the Spark wallet for any wallet type and without a wallet', async () => {
    const hook = mountHook();
    await act(async () => {
      await hook.addLightningWallet({ ...importedWallet(), type: 'watchOnly' });
      await hook.addLightningWallet();
    });

    expect(mockCreateSparkWallet).toHaveBeenCalledTimes(2);
    expect(mockFindUser).not.toHaveBeenCalled();
  });

  it('passes a failed Spark creation to the caller', async () => {
    mockCreateSparkWallet.mockRejectedValueOnce(new Error('spark failed'));
    const hook = mountHook();
    await expect(hook.addLightningWallet(importedWallet())).rejects.toThrow('spark failed');
  });
});
