import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

const mockNavigate = jest.fn();
const mockSetParams = jest.fn();
const mockSetOptions = jest.fn();
const mockGoBack = jest.fn();
const mockDispatch = jest.fn();
const mockUnsubscribe = jest.fn();
const mockListeners = {};
const mockAddListener = jest.fn((event, listener) => {
  mockListeners[event] = listener;
  return mockUnsubscribe;
});
const mockAlert = jest.fn();
const mockFromBase64 = jest.fn();
const mockRouteParams = { walletID: 'multisig-wallet', psbtBase64: 'initial' };

jest.mock('../../blue_modules/storage-context', () => {
  const ReactModule = require('react');
  return { BlueStorageContext: ReactModule.createContext({}) };
});
jest.mock('@react-navigation/native', () => {
  const actual = jest.requireActual('@react-navigation/native');
  return {
    ...actual,
    useNavigation: () => ({
      navigate: mockNavigate,
      setParams: mockSetParams,
      setOptions: mockSetOptions,
      addListener: mockAddListener,
      goBack: mockGoBack,
      dispatch: mockDispatch,
    }),
    useRoute: () => ({ params: mockRouteParams }),
    useTheme: () => require('../../components/themes').BlueDarkTheme,
  };
});
jest.mock('../../blue_modules/BlueElectrum', () => ({ ping: jest.fn(), waitTillConnected: jest.fn() }));
jest.mock('../../blue_modules/notifications', () => ({ majorTomToGroundControl: jest.fn() }));
jest.mock('../../components/Alert', () => mockAlert);
jest.mock('../../components/DynamicQRCode', () => ({ DynamicQRCode: () => null }));
jest.mock('../../class/biometrics', () => ({
  __esModule: true,
  default: {
    isBiometricUseCapableAndEnabled: jest.fn(() => Promise.resolve(false)),
    unlockWithBiometrics: jest.fn(() => Promise.resolve(true)),
  },
}));
jest.mock('../../blue_modules/currency', () => ({
  satoshiToBTC: value => String(value / 100000000),
  satoshiToLocalCurrency: value => `$${value}`,
}));
jest.mock('../../class/bip322', () => {
  const actual = jest.requireActual('../../class/bip322');
  return {
    ...actual,
    extractSimpleSignatureFromPsbt: jest.fn(actual.extractSimpleSignatureFromPsbt),
    consumeBip322PendingSession: jest.fn(actual.consumeBip322PendingSession),
  };
});
jest.mock('bitcoinjs-lib', () => ({
  Psbt: { fromBase64: (...args) => mockFromBase64(...args) },
  Transaction: { fromHex: jest.fn(() => ({ getId: () => 'txid' })) },
  address: { fromOutputScript: () => 'bc1qowned00000000000000000000000000000000' },
}));

const PsbtMultisig = require('../../screen/send/psbtMultisig').default;
const { BlueStorageContext } = require('../../blue_modules/storage-context');
const loc = require('../../loc').default;
const {
  registerBip322PendingSession,
  hasBip322PendingSession,
  extractSimpleSignatureFromPsbt,
  consumeBip322PendingSession,
} = require('../../class/bip322');

// A to_sign PSBT of BIP-322 has one OP_RETURN output of 0 sat and so no address.
const WITNESS = [Buffer.alloc(0), Buffer.from([0x30, 0x01]), Buffer.from([0x51, 0xae])];
const makeBip322Psbt = () => ({
  txOutputs: [{ script: Buffer.from([0x6a]), value: 0 }],
  combine: jest.fn(),
  finalizeAllInputs: jest.fn(),
  extractTransaction: jest.fn(() => ({ ins: [{ witness: WITNESS }], toHex: () => 'txhex' })),
  toHex: jest.fn(() => 'psbt-hex'),
});
const makeSendPsbt = () => ({
  txInputs: [{ hash: Buffer.alloc(32, 1), index: 0 }],
  data: { inputs: [{ witnessUtxo: { script: Buffer.alloc(0), value: 2234 } }] },
  txOutputs: [{ address: 'bc1qexternal0000000000000000000000000000000', value: 1000 }],
  combine: jest.fn(),
  finalizeAllInputs: jest.fn(),
  extractTransaction: jest.fn(() => ({ toHex: () => 'txhex' })),
  toHex: jest.fn(() => 'psbt-hex'),
});

let wallet;
let activePsbt;
let alertSpy;

const renderPsbt = () =>
  render(
    <BlueStorageContext.Provider value={{ wallets: [wallet], fetchAndSaveWalletTransactions: jest.fn() }}>
      <PsbtMultisig />
    </BlueStorageContext.Provider>,
  );

const confirmButtonProps = screen =>
  screen.UNSAFE_getAllByProps({ testID: 'PsbtMultisigConfirmButton' }).find(node => 'title' in node.props).props;

beforeEach(() => {
  jest.clearAllMocks();
  for (const key of Object.keys(mockListeners)) delete mockListeners[key];
  mockRouteParams.walletID = 'multisig-wallet';
  mockRouteParams.psbtBase64 = 'initial';
  delete mockRouteParams.bip322SessionId;
  delete mockRouteParams.receivedPSBTBase64;
  delete mockRouteParams.launchedBy;
  activePsbt = makeSendPsbt();
  mockFromBase64.mockImplementation(() => activePsbt);
  wallet = {
    getID: jest.fn(() => 'multisig-wallet'),
    getM: jest.fn(() => 2),
    weOwnAddress: jest.fn(address => address.includes('owned')),
    isSegwit: jest.fn(() => true),
    hasCosignerSignedPSBT: jest.fn(() => false),
    canSignThisPsbt: jest.fn(() => true),
    calculateHowManySignaturesWeHaveFromPsbt: jest.fn(() => 2),
    cosignPsbt: jest.fn(),
    broadcastTx: jest.fn(() => Promise.resolve(true)),
  };
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => {
  alertSpy.mockRestore();
});

describe('PsbtMultisig without bip322SessionId (send flow as on develop)', () => {
  it('neither retitles the screen nor guards leaving it, and keeps the send button and the fee', async () => {
    const screen = renderPsbt();
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockSetOptions).not.toHaveBeenCalled();
    expect(mockAddListener).not.toHaveBeenCalled();
    expect(confirmButtonProps(screen).title).toBe(loc.send.confirm_sendNow);
    expect(screen.queryByText(loc.multisig.bip322_login_title)).toBeNull();
    expect(screen.getByTestId('PsbtMultisigFee')).toHaveTextContent('0.00001234 BTC');

    screen.unmount();
    expect(mockUnsubscribe).not.toHaveBeenCalled();
  });

  it('broadcasts once for two presses of Confirm and never touches BIP-322', async () => {
    jest.useFakeTimers();
    let resolveBroadcast;
    wallet.broadcastTx.mockReturnValue(
      new Promise(resolve => {
        resolveBroadcast = resolve;
      }),
    );
    const screen = renderPsbt();
    const confirm = screen.getByTestId('PsbtMultisigConfirmButton');

    await act(async () => {
      fireEvent.press(confirm);
      fireEvent.press(confirm);
      await Promise.resolve();
    });
    await act(async () => {
      resolveBroadcast(true);
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });

    expect(wallet.broadcastTx).toHaveBeenCalledTimes(1);
    expect(wallet.broadcastTx).toHaveBeenCalledWith('txhex');
    expect(mockNavigate).toHaveBeenCalledWith('Success', { fee: 1234, amount: expect.any(String) });
    expect(extractSimpleSignatureFromPsbt).not.toHaveBeenCalled();
    expect(consumeBip322PendingSession).not.toHaveBeenCalled();
    expect(mockGoBack).not.toHaveBeenCalled();

    await act(async () => {
      jest.runAllTimers();
      for (let i = 0; i < 10; i++) await Promise.resolve();
    });
    screen.unmount();
    expect(consumeBip322PendingSession).not.toHaveBeenCalled();
    jest.useRealTimers();
  });
});

describe('PsbtMultisig with bip322SessionId (BIP-322 co-signing)', () => {
  const sessionId = 'bip322-test-session';
  let resolve;
  let reject;

  beforeEach(() => {
    activePsbt = makeBip322Psbt();
    mockRouteParams.bip322SessionId = sessionId;
    resolve = jest.fn();
    reject = jest.fn();
    registerBip322PendingSession(sessionId, resolve, reject);
  });

  it('renders a PSBT whose only output is OP_RETURN without fee or destination', async () => {
    const screen = renderPsbt();
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText(loc.multisig.bip322_login_title)).toBeTruthy();
    expect(confirmButtonProps(screen).title).toBe(loc.multisig.confirm);
    expect(screen.queryByTestId('PsbtMultisigFee')).toBeNull();
    expect(screen.queryByTestId('PsbtMultisigOutput')).toBeNull();
    expect(mockSetOptions).toHaveBeenCalledWith({ title: loc.multisig.bip322_login_header });
    screen.unmount();
  });

  it('resolves the pending request once, closes the screen and never broadcasts', async () => {
    const screen = renderPsbt();
    const confirm = screen.getByTestId('PsbtMultisigConfirmButton');

    await act(async () => {
      fireEvent.press(confirm);
      fireEvent.press(confirm);
      await Promise.resolve();
    });

    // Witness stack as consensus bytes: 3 items, each with its length.
    const expected = Buffer.from([3, 0, 2, 0x30, 0x01, 2, 0x51, 0xae]).toString('base64');
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith(expected);
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    expect(wallet.broadcastTx).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(hasBip322PendingSession(sessionId)).toBe(false);

    screen.unmount();
    expect(reject).not.toHaveBeenCalled();
  });

  it('asks before leaving while unsigned and lets the screen go after the signature', async () => {
    const screen = renderPsbt();
    const leave = { preventDefault: jest.fn(), data: { action: { type: 'GO_BACK' } } };

    mockListeners.beforeRemove(leave);
    expect(leave.preventDefault).toHaveBeenCalled();
    const [title, message] = Alert.alert.mock.calls[0];
    expect(title).toBe(loc.multisig.bip322_cancel_title);
    expect(message).toBe(loc.multisig.bip322_cancel_message);

    await act(async () => {
      fireEvent.press(screen.getByTestId('PsbtMultisigConfirmButton'));
      await Promise.resolve();
    });
    const after = { preventDefault: jest.fn(), data: { action: { type: 'GO_BACK' } } };
    mockListeners.beforeRemove(after);
    expect(after.preventDefault).not.toHaveBeenCalled();
    screen.unmount();
  });

  it('leaves once after "Cancel sign-in" without asking again', () => {
    const screen = renderPsbt();
    const action = { type: 'GO_BACK' };
    const leave = { preventDefault: jest.fn(), data: { action } };

    mockListeners.beforeRemove(leave);
    const buttons = Alert.alert.mock.calls[0][2];
    buttons.find(b => b.text === loc.multisig.bip322_cancel_confirm).onPress();
    expect(mockDispatch).toHaveBeenCalledWith(action);

    const again = { preventDefault: jest.fn(), data: { action } };
    mockListeners.beforeRemove(again);
    expect(again.preventDefault).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledTimes(1);

    screen.unmount();
    expect(reject).toHaveBeenCalledTimes(1);
  });

  it('rejects the pending request when the screen goes away without a signature', () => {
    const screen = renderPsbt();
    screen.unmount();

    expect(mockUnsubscribe).toHaveBeenCalled();
    expect(reject).toHaveBeenCalledTimes(1);
    expect(reject.mock.calls[0][0]).toEqual(expect.any(Error));
    expect(resolve).not.toHaveBeenCalled();
    expect(hasBip322PendingSession(sessionId)).toBe(false);
  });

  it('alerts when the signature cannot be extracted and allows another try', async () => {
    // finalizeAllInputs() of the mock returns nothing, so each press extracts exactly once.
    activePsbt.extractTransaction.mockImplementationOnce(() => {
      throw new Error('not finalized');
    });
    const screen = renderPsbt();

    await act(async () => {
      fireEvent.press(screen.getByTestId('PsbtMultisigConfirmButton'));
      await Promise.resolve();
    });
    await waitFor(() => expect(mockAlert).toHaveBeenCalledWith(expect.any(Error)));
    expect(resolve).not.toHaveBeenCalled();
    expect(hasBip322PendingSession(sessionId)).toBe(true);

    await act(async () => {
      fireEvent.press(screen.getByTestId('PsbtMultisigConfirmButton'));
      await Promise.resolve();
    });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(wallet.broadcastTx).not.toHaveBeenCalled();
    screen.unmount();
  });
});
