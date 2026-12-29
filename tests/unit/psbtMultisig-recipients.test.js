import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import * as bip39 from 'bip39';
import * as bitcoin from 'bitcoinjs-lib';

import { MultisigHDWallet } from '../../class';
import { registerBip322PendingSession, buildToSignPsbt } from '../../class/bip322';
import { summarizeMultisigPsbt } from '../../helpers/summarizeMultisigPsbt';

const { ECPairFactory } = require('ecpair');
const eccModule = require('../../blue_modules/noble_ecc');
const ECPair = ECPairFactory(eccModule.default ? eccModule.default : eccModule);

const mockNavigate = jest.fn();
let mockRouteParams;

jest.mock('../../blue_modules/storage-context', () => {
  const ReactModule = require('react');
  return { BlueStorageContext: ReactModule.createContext({}) };
});
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({ navigate: mockNavigate, setParams: jest.fn(), setOptions: jest.fn(), addListener: () => () => {} }),
  useRoute: () => ({ params: mockRouteParams }),
  useTheme: () => require('../../components/themes').BlueDarkTheme,
}));
jest.mock('../../blue_modules/BlueElectrum', () => ({
  ping: jest.fn(() => Promise.resolve()),
  waitTillConnected: jest.fn(() => Promise.resolve()),
}));
jest.mock('../../blue_modules/notifications', () => ({ majorTomToGroundControl: jest.fn() }));
jest.mock('../../components/Alert', () => jest.fn());
jest.mock('../../components/DynamicQRCode', () => ({ DynamicQRCode: () => null }));
jest.mock('../../class/biometrics', () => ({
  __esModule: true,
  default: { isBiometricUseCapableAndEnabled: jest.fn(() => Promise.resolve(false)) },
}));

const PsbtMultisig = require('../../screen/send/psbtMultisig').default;
const { BlueStorageContext } = require('../../blue_modules/storage-context');
const loc = require('../../loc').default;
const currency = require('../../blue_modules/currency');

// a fixed rate, so that rendering fiat amounts needs no network
currency._setExchangeRate('BTC_USD', 10000);
currency._setSkipUpdateExchangeRate();

const mnemonics = [bip39.generateMnemonic(), bip39.generateMnemonic()];

const makeWallet = (path, seeds) => {
  const wallet = new MultisigHDWallet();
  wallet.setDerivationPath(path);
  wallet.setM(2);
  for (const mnemonic of seeds) wallet.addCosigner(mnemonic);
  wallet.broadcastTx = jest.fn(() => Promise.resolve(true));
  return wallet;
};

const vault = makeWallet(MultisigHDWallet.PATH_NATIVE_SEGWIT, mnemonics);
const legacyVault = makeWallet(MultisigHDWallet.PATH_LEGACY, mnemonics);
const changeAddress = vault._getInternalAddressByIndex(0);

const makeRecipient = () => bitcoin.payments.p2wpkh({ pubkey: ECPair.makeRandom().publicKey }).address;
const recipient = makeRecipient();
const otherRecipient = makeRecipient();
const p2pk = bitcoin.payments.p2pk({ pubkey: ECPair.makeRandom().publicKey }).output;
const opReturn = bitcoin.payments.embed({ data: [Buffer.from('generated data')] }).output;

let inputCounter = 0;
const addVaultInput = (psbt, wallet, value) => {
  const address = wallet._getExternalAddressByIndex(inputCounter % 5);
  const previousTx = new bitcoin.Transaction();
  previousTx.addInput(Buffer.alloc(32, ++inputCounter), 0);
  previousTx.addOutput(bitcoin.address.toOutputScript(address), value);
  wallet._addPsbtInput(psbt, { address, txId: previousTx.getId(), vout: 0, txhex: previousTx.toHex(), value }, 0xfffffffd);
};

const makePsbt = (inputValues, outputs, wallet = vault) => {
  const psbt = new bitcoin.Psbt();
  inputValues.forEach(value => addVaultInput(psbt, wallet, value));
  outputs.forEach(output => psbt.addOutput(output));
  return psbt;
};

const renderPsbt = (psbt, params = {}) => {
  mockRouteParams = { walletID: vault.getID(), psbtBase64: psbt.toBase64(), ...params };
  return render(
    <BlueStorageContext.Provider value={{ wallets: [vault], fetchAndSaveWalletTransactions: jest.fn() }}>
      <PsbtMultisig />
    </BlueStorageContext.Provider>,
  );
};

const textOf = node => {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.children);
};
const recipientsOf = screen => screen.queryAllByTestId('PsbtMultisigRecipient').map(textOf);
const feeOf = screen => textOf(screen.getByTestId('PsbtMultisigFee'));

beforeEach(() => jest.clearAllMocks());

describe('PsbtMultisig recipients', () => {
  it('shows one recipient by its address only, and neither shows nor counts the change', () => {
    const screen = renderPsbt(
      makePsbt(
        [100000],
        [
          { address: changeAddress, value: 69000 },
          { address: recipient, value: 30000 },
        ],
      ),
    );

    expect(screen.getByText('0.0003')).toBeTruthy();
    expect(screen.getByText('$3.00')).toBeTruthy();
    expect(recipientsOf(screen)).toEqual([recipient]);
    expect(textOf(screen.toJSON())).not.toContain(changeAddress);
    expect(feeOf(screen)).toBe('Fee: $0.10 - 0.00001 BTC');
  });

  it('shows all of several recipients, each with its amount', () => {
    const outputs = Array.from({ length: 20 }, () => ({ address: recipient, value: 1000 }));
    const screen = renderPsbt(makePsbt([100000], [...outputs, { address: otherRecipient, value: 70000 }]));

    expect(screen.getByText('0.0009')).toBeTruthy();
    expect(recipientsOf(screen)).toEqual([...outputs.map(() => `${recipient}0.00001 BTC`), `${otherRecipient}0.0007 BTC`]);
  });

  it('shows a single output without an address as unknown recipient and counts it', () => {
    const screen = renderPsbt(makePsbt([100000], [{ script: p2pk, value: 90000 }]));

    expect(screen.getByText('0.0009')).toBeTruthy();
    expect(recipientsOf(screen)).toEqual([loc.multisig.unknown_recipient]);
  });

  it('shows outputs without an address among several recipients with their amounts', () => {
    const screen = renderPsbt(
      makePsbt(
        [100000],
        [
          { address: recipient, value: 10000 },
          { script: p2pk, value: 70000 },
          { script: opReturn, value: 5000 },
        ],
      ),
    );

    const unknown = loc.multisig.unknown_recipient;
    expect(screen.getByText('0.00085')).toBeTruthy();
    expect(recipientsOf(screen)).toEqual([`${recipient}0.0001 BTC`, `${unknown}0.0007 BTC`, `${unknown}0.00005 BTC`]);
  });

  it('does not show an output without an address and without money', () => {
    const screen = renderPsbt(
      makePsbt(
        [100000],
        [
          { script: opReturn, value: 0 },
          { address: recipient, value: 90000 },
        ],
      ),
    );

    expect(recipientsOf(screen)).toEqual([recipient]);
  });

  it('says that the fee is unknown when an input amount is not proven', () => {
    const psbt = makePsbt([50000], [{ address: recipient, value: 40000 }]);
    psbt.addInput({ hash: Buffer.alloc(32, 0xcd), index: 1 });
    const screen = renderPsbt(psbt);

    expect(feeOf(screen)).toBe(loc.multisig.fee_unknown);
    expect(screen.getByText('0.0004')).toBeTruthy();
  });

  it('passes the same total and fee to the success screen', async () => {
    jest.useFakeTimers();
    const psbt = makePsbt(
      [100000],
      [
        { address: recipient, value: 10000 },
        { script: p2pk, value: 20000 },
        { address: changeAddress, value: 69000 },
      ],
    );
    const screen = renderPsbt(psbt);
    fireEvent.press(screen.getByTestId('PsbtMultisigSignButton'));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(100);
    });
    // the vault holds enough keys, so the PSBT is finalized now and the amounts stay the same
    expect(screen.getByText('0.0003')).toBeTruthy();
    expect(feeOf(screen)).toBe('Fee: $0.10 - 0.00001 BTC');

    fireEvent.press(screen.getByTestId('PsbtMultisigConfirmButton'));
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('Success', { fee: 1000, amount: '0.0003' }));
    await act(async () => {
      jest.runAllTimers();
    });
    jest.useRealTimers();
  });

  it('shows no amounts, recipients or fee in BIP-322 mode', async () => {
    const payment = bitcoin.payments.p2wsh({ address: vault._getExternalAddressByIndex(0) });
    const psbt = buildToSignPsbt({
      message: 'generated message',
      addressScriptPubKey: payment.output,
      witnessScript: Buffer.from([0x51]),
      bip32Derivation: [],
    });
    registerBip322PendingSession('session', jest.fn(), jest.fn());
    const screen = renderPsbt(psbt, { bip322SessionId: 'session' });
    await act(async () => {});

    expect(screen.getByText(loc.multisig.bip322_login_title)).toBeTruthy();
    expect(recipientsOf(screen)).toEqual([]);
    expect(screen.queryByTestId('PsbtMultisigFee')).toBeNull();
    expect(textOf(screen.toJSON())).not.toContain('BTC');
  });
});

describe('summarizeMultisigPsbt', () => {
  it('decides ownership by the derivation of the wallet, not by data in the PSBT', () => {
    const psbt = makePsbt([100000], []);
    // a complete change output of the vault, but paid to another address
    const claimed = vault._getOutputDataForChange({ address: changeAddress, value: 90000 });
    psbt.addOutput({ ...claimed, address: recipient });

    expect(summarizeMultisigPsbt(psbt, vault)).toEqual({ recipients: [{ address: recipient, value: 90000 }], sent: 90000, fee: 10000 });
  });

  it('gives no fee when the amount of an input has no matching previous transaction', () => {
    const withoutPreviousTx = new bitcoin.Psbt();
    const script = bitcoin.address.toOutputScript(vault._getExternalAddressByIndex(0));
    withoutPreviousTx.addInput({ hash: Buffer.alloc(32, 1), index: 0, witnessUtxo: { script, value: 5000 } });
    expect(summarizeMultisigPsbt(withoutPreviousTx, vault).fee).toBeUndefined();

    const otherTx = new bitcoin.Transaction();
    otherTx.addInput(Buffer.alloc(32, 2), 0);
    otherTx.addOutput(p2pk, 5000);
    const mismatch = {
      txInputs: [{ hash: Buffer.alloc(32, 1), index: 0 }],
      txOutputs: [],
      data: { inputs: [{ nonWitnessUtxo: otherTx.toBuffer() }] },
    };
    expect(summarizeMultisigPsbt(mismatch, vault).fee).toBeUndefined();

    const contradictory = makePsbt([20000], []);
    contradictory.data.inputs[0].witnessUtxo.value = 25000;
    expect(summarizeMultisigPsbt(contradictory, vault).fee).toBeUndefined();
  });

  it('calculates the fee of legacy vault inputs from their previous transactions', () => {
    const psbt = makePsbt([20000, 15000], [{ address: recipient, value: 30000 }], legacyVault);
    expect(summarizeMultisigPsbt(psbt, legacyVault)).toMatchObject({ sent: 30000, fee: 5000 });
  });

  it('gives no fee when the outputs exceed the inputs', () => {
    const psbt = makePsbt([20000], [{ address: recipient, value: 30000 }]);
    expect(summarizeMultisigPsbt(psbt, vault).fee).toBeUndefined();
  });
});
