import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import * as bip39 from 'bip39';
import * as bitcoin from 'bitcoinjs-lib';

import { MultisigHDWallet } from '../../class';
import { registerBip322PendingSession, buildToSignPsbt } from '../../class/bip322';
import { formatTransactionOutput } from '../../helpers/formatTransactionOutput';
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

const keyPair = ECPair.makeRandom();
const recipient = bitcoin.payments.p2wpkh({ pubkey: keyPair.publicKey }).address;
const p2pk = bitcoin.payments.p2pk({ pubkey: keyPair.publicKey }).output;
const publicKey = keyPair.publicKey.toString('hex');
const opReturn = bitcoin.payments.embed({ data: [Buffer.from('generated data')] }).output;

let inputCounter = 0;
const addVaultInput = (psbt, wallet, value) => {
  const address = wallet._getExternalAddressByIndex(inputCounter % 5);
  const previousTx = new bitcoin.Transaction();
  previousTx.addInput(Buffer.alloc(32, ++inputCounter), 0);
  previousTx.addOutput(bitcoin.address.toOutputScript(address), value);
  wallet._addPsbtInput(psbt, { address, txId: previousTx.getId(), vout: 0, txhex: previousTx.toHex(), value }, 0xfffffffd);
  return previousTx.getId();
};

const makePsbt = (inputValues, outputs, wallet = vault) => {
  const psbt = new bitcoin.Psbt();
  inputValues.forEach(value => addVaultInput(psbt, wallet, value));
  outputs.forEach(output => psbt.addOutput(output));
  return psbt;
};

const renderPsbt = (psbt, { wallet = vault, ...params } = {}) => {
  mockRouteParams = { walletID: wallet.getID(), psbtBase64: psbt.toBase64(), ...params };
  return render(
    <BlueStorageContext.Provider value={{ wallets: [wallet], fetchAndSaveWalletTransactions: jest.fn() }}>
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
const texts = (screen, testID) => screen.queryAllByTestId(testID).map(textOf);
const visible = screen => textOf(screen.toJSON());

const expectTotals = (screen, { inputs, sent, back, fee }) => {
  expect(texts(screen, 'PsbtMultisigInputTotal')).toEqual([inputs]);
  expect(texts(screen, 'PsbtMultisigSent')).toEqual([sent]);
  expect(texts(screen, 'PsbtMultisigBackToVault')).toEqual([back]);
  expect(texts(screen, 'PsbtMultisigFee')).toEqual([fee]);
};

beforeEach(() => jest.clearAllMocks());

describe('PsbtMultisig inputs and outputs', () => {
  it('shows a normal payment with the vault change marked and not counted as sent', () => {
    const screen = renderPsbt(
      makePsbt(
        [100000],
        [
          { address: changeAddress, value: 69000 },
          { address: recipient, value: 30000 },
        ],
      ),
    );

    expectTotals(screen, { inputs: '0.001 BTC', sent: '0.0003 BTC', back: '0.00069 BTC', fee: '0.00001 BTC' });
    expect(texts(screen, 'PsbtMultisigOutput')).toEqual([`${recipient}0.0003 BTC`]);
    expect(texts(screen, 'PsbtMultisigVaultOutput')).toEqual([`${loc.multisig.back_to_vault}${changeAddress}0.00069 BTC`]);
    // outputs to others come first, whatever their position in the transaction
    expect(visible(screen).indexOf(recipient)).toBeLessThan(visible(screen).indexOf(changeAddress));
  });

  it('shows a P2PK output with its public key and counts it', () => {
    const screen = renderPsbt(
      makePsbt(
        [100000],
        [
          { address: recipient, value: 10000 },
          { script: p2pk, value: 80000 },
        ],
      ),
    );

    expectTotals(screen, { inputs: '0.001 BTC', sent: '0.0009 BTC', back: '0 BTC', fee: '0.0001 BTC' });
    expect(texts(screen, 'PsbtMultisigOutput')[1]).toBe(`${loc.send.output_public_key}${publicKey}0.0008 BTC`);
  });

  it('shows an OP_RETURN output with its script and amount', () => {
    const screen = renderPsbt(
      makePsbt(
        [100000],
        [
          { script: opReturn, value: 0 },
          { script: opReturn, value: 5000 },
          { address: recipient, value: 90000 },
        ],
      ),
    );

    expectTotals(screen, { inputs: '0.001 BTC', sent: '0.00095 BTC', back: '0 BTC', fee: '0.00005 BTC' });
    const outputs = texts(screen, 'PsbtMultisigOutput');
    expect(outputs[0]).toBe(`${loc.send.output_data}${opReturn.toString('hex')}0 BTC`);
    expect(outputs[1]).toBe(`${loc.send.output_data}${opReturn.toString('hex')}0.00005 BTC`);
  });

  it('lists every output of a transaction with many, a script output last included', () => {
    const outputs = Array.from({ length: 20 }, () => ({ address: recipient, value: 1000 }));
    const screen = renderPsbt(makePsbt([100000], [...outputs, { script: p2pk, value: 70000 }]));

    const shown = texts(screen, 'PsbtMultisigOutput');
    expect(shown).toHaveLength(21);
    expect(shown[20]).toBe(`${loc.send.output_public_key}${publicKey}0.0007 BTC`);
  });

  it('shortens a long script but keeps its output visible and shows all of it on request', () => {
    const script = bitcoin.payments.embed({ data: [Buffer.alloc(400, 0xab)] }).output;
    const hex = script.toString('hex');
    const screen = renderPsbt(makePsbt([100000], [{ script, value: 90000 }]));

    const showFullScript = loc.formatString(loc.multisig.show_full_script, { number: script.length });
    const preview = `${hex.slice(0, 100)} … ${hex.slice(-100)}`;
    expect(texts(screen, 'PsbtMultisigOutput')).toEqual([`${loc.send.output_data}${preview}${showFullScript}0.0009 BTC`]);

    fireEvent.press(screen.getByTestId('PsbtMultisigShowFullScript'));
    expect(texts(screen, 'PsbtMultisigOutput')).toEqual([`${loc.send.output_data}${hex}0.0009 BTC`]);
  });

  it('counts several inputs and shows the amount of each in the details', () => {
    const psbt = new bitcoin.Psbt();
    const txids = [50000, 30000, 25000].map(value => addVaultInput(psbt, vault, value));
    psbt.addOutput({ address: recipient, value: 100000 });
    const screen = renderPsbt(psbt);

    expect(visible(screen)).toContain(loc.formatString(loc.multisig.inputs, { number: 3 }));
    expectTotals(screen, { inputs: '0.00105 BTC', sent: '0.001 BTC', back: '0 BTC', fee: '0.00005 BTC' });
    expect(screen.queryByTestId('PsbtMultisigInput')).toBeNull();

    fireEvent.press(screen.getByTestId('PsbtMultisigInputs'));
    const amounts = ['0.0005 BTC', '0.0003 BTC', '0.00025 BTC'];
    expect(texts(screen, 'PsbtMultisigInput')).toEqual(txids.map((txid, index) => `${txid}:0${amounts[index]}`));
  });

  it('says that an input amount is unknown instead of showing a total or a fee', () => {
    const psbt = makePsbt([50000], [{ address: recipient, value: 40000 }]);
    psbt.addInput({ hash: Buffer.alloc(32, 0xcd), index: 1 });
    const screen = renderPsbt(psbt);

    const unknown = loc.multisig.unknown_amount;
    expectTotals(screen, { inputs: unknown, sent: '0.0004 BTC', back: '0 BTC', fee: unknown });
    expect(screen.getByText(loc.multisig.fee_unknown)).toBeTruthy();

    fireEvent.press(screen.getByTestId('PsbtMultisigInputs'));
    expect(texts(screen, 'PsbtMultisigInput')[0]).toContain('0.0005 BTC');
    expect(texts(screen, 'PsbtMultisigInput')[1]).toContain(unknown);
  });

  it('passes the same total and fee to the success screen, script outputs included', async () => {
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
    expectTotals(screen, { inputs: '0.001 BTC', sent: '0.0003 BTC', back: '0.00069 BTC', fee: '0.00001 BTC' });

    fireEvent.press(screen.getByTestId('PsbtMultisigConfirmButton'));
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('Success', { fee: 1000, amount: '0.0003' }));
    await act(async () => {
      jest.runAllTimers();
    });
    jest.useRealTimers();
  });

  it('shows no amounts, inputs or outputs in BIP-322 mode', async () => {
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
    for (const testID of ['PsbtMultisigInputs', 'PsbtMultisigOutput', 'PsbtMultisigVaultOutput', 'PsbtMultisigSent', 'PsbtMultisigFee']) {
      expect(screen.queryByTestId(testID)).toBeNull();
    }
    expect(visible(screen)).not.toContain('BTC');
  });
});

describe('summarizeMultisigPsbt', () => {
  it('decides ownership by the derivation of the wallet, not by data in the PSBT', () => {
    const psbt = makePsbt([100000], []);
    // a complete change output of the vault, but paid to another address
    const claimed = vault._getOutputDataForChange({ address: changeAddress, value: 90000 });
    psbt.addOutput({ ...claimed, address: recipient });

    const { outputs, sent, backToVault } = summarizeMultisigPsbt(psbt, vault);
    expect(outputs[0].isVault).toBe(false);
    expect(sent).toBe(90000);
    expect(backToVault).toBe(0);
  });

  it('leaves the amount of a segwit vault input unknown without its previous transaction', () => {
    const psbt = new bitcoin.Psbt();
    const script = bitcoin.address.toOutputScript(vault._getExternalAddressByIndex(0));
    psbt.addInput({ hash: Buffer.alloc(32, 1), index: 0, witnessUtxo: { script, value: 5000 } });
    expect(summarizeMultisigPsbt(psbt, vault)).toMatchObject({ inputTotal: undefined, fee: undefined });
  });

  it('leaves an amount unknown that nothing in the PSBT proves', () => {
    const notVault = new bitcoin.Psbt();
    notVault.addInput({
      hash: Buffer.alloc(32, 1),
      index: 0,
      witnessUtxo: { script: bitcoin.address.toOutputScript(recipient), value: 5000 },
    });
    expect(summarizeMultisigPsbt(notVault, vault).inputs[0].value).toBeUndefined();

    const legacy = new bitcoin.Psbt();
    const legacyScript = bitcoin.address.toOutputScript(legacyVault._getExternalAddressByIndex(0));
    legacy.addInput({ hash: Buffer.alloc(32, 1), index: 0, witnessUtxo: { script: legacyScript, value: 5000 } });
    expect(summarizeMultisigPsbt(legacy, legacyVault).inputs[0].value).toBeUndefined();

    const otherTx = new bitcoin.Transaction();
    otherTx.addInput(Buffer.alloc(32, 2), 0);
    otherTx.addOutput(p2pk, 5000);
    const mismatch = {
      txInputs: [{ hash: Buffer.alloc(32, 1), index: 0 }],
      txOutputs: [],
      data: { inputs: [{ nonWitnessUtxo: otherTx.toBuffer() }] },
    };
    expect(summarizeMultisigPsbt(mismatch, vault)).toMatchObject({ inputTotal: undefined, fee: undefined });

    const contradictory = makePsbt([20000], []);
    contradictory.data.inputs[0].witnessUtxo.value = 25000;
    expect(summarizeMultisigPsbt(contradictory, vault).inputs[0].value).toBeUndefined();
  });

  it('reads the amounts of legacy vault inputs from their previous transactions', () => {
    const psbt = makePsbt([20000, 15000], [{ address: recipient, value: 30000 }], legacyVault);
    expect(summarizeMultisigPsbt(psbt, legacyVault)).toMatchObject({ inputTotal: 35000, sent: 30000, backToVault: 0, fee: 5000 });
  });

  it('gives no fee when the outputs exceed the inputs', () => {
    const psbt = makePsbt([20000], [{ address: recipient, value: 30000 }]);
    expect(summarizeMultisigPsbt(psbt, vault)).toMatchObject({ inputTotal: 20000, fee: undefined });
  });
});

describe('formatTransactionOutput', () => {
  it('labels scripts it does not know, and an empty one', () => {
    expect(formatTransactionOutput({ script: Buffer.from([0x51]) })).toEqual({ label: loc.send.output_script, text: '51' });
    expect(formatTransactionOutput({ script: Buffer.alloc(0) })).toEqual({ label: loc.send.output_script, text: loc.send.output_empty });

    const wrongPush = Buffer.from(p2pk);
    wrongPush[0] = bitcoin.opcodes.OP_NOP;
    expect(formatTransactionOutput({ script: wrongPush })).toEqual({ label: loc.send.output_script, text: wrongPush.toString('hex') });
  });

  it('shows an uncompressed public key in full', () => {
    const { publicKey: pubkey } = ECPair.makeRandom({ compressed: false });
    const { output: script } = bitcoin.payments.p2pk({ pubkey });
    expect(formatTransactionOutput({ script })).toEqual({ label: loc.send.output_public_key, text: pubkey.toString('hex') });
  });
});
