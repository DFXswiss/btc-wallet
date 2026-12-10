import React from 'react';
import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { ActivityIndicator } from 'react-native';
import { fireEvent, render, act, waitFor } from '@testing-library/react-native';
import { PaymentDetails_Tags, PaymentStatus, PaymentType } from '@breeztech/breez-sdk-spark-react-native';

jest.mock('../../blue_modules/BlueElectrum', () => ({ connectMain: jest.fn() }));
jest.mock('../../blue_modules/currency', () => ({
  init: jest.fn(),
  mostRecentFetchedRate: jest.fn(() => Promise.resolve({})),
  isRateOutdated: jest.fn(() => Promise.resolve(false)),
  updateExchangeRate: jest.fn(() => Promise.resolve()),
  fiatToBTC: jest.fn(() => 0),
  btcToSatoshi: jest.fn(v => Math.round(Number(v) * 1e8)),
  satoshiToBTC: jest.fn(() => 0),
  getCurrencySymbol: jest.fn(() => '$'),
  satoshiToLocalCurrency: () => '0',
  preferredFiatCurrency: { endPointKey: 'USD' },
}));
jest.mock('../../blue_modules/notifications', () => ({
  majorTomToGroundControl: jest.fn(),
  tryToObtainPermissions: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../hooks/nfc.hook', () => {
  const startReading = jest.fn();
  const stopReading = jest.fn();
  const state = { isNfcActive: false };
  return {
    useNFC: () => ({
      get isNfcActive() {
        return state.isNfcActive;
      },
      startReading,
      stopReading,
    }),
    __nfc: { startReading, stopReading, state },
  };
});
jest.mock('../../components/QRCodeComponent', () => {
  const RN = require('react');
  const { Text, View } = require('react-native');
  const QRCodeComponent = ({ value }) => {
    return value ? RN.createElement(View, { testID: 'QRCode' }) : RN.createElement(Text, { testID: 'QRCode' }, 'this is a QR code');
  };
  QRCodeComponent.propTypes = { value: require('prop-types').string };
  return QRCodeComponent;
});
jest.mock('../../screen/send/success', () => {
  const RN = require('react');
  const { Text } = require('react-native');
  /* eslint-disable react/prop-types */
  const SuccessView = ({ amount }) => RN.createElement(Text, { testID: 'SuccessView' }, amount == null ? 'paid' : String(amount));
  /* eslint-enable react/prop-types */
  return { SuccessView };
});
jest.mock('../../helpers/errors', () => ({ reportError: jest.fn() }));
jest.mock('react-native-haptic-feedback', () => ({ trigger: jest.fn() }));

jest.mock('../../BlueComponents', () => {
  const React = require('react');
  const { TouchableOpacity, View } = require('react-native');
  const actual = jest.requireActual('../../BlueComponents');
  /* eslint-disable react/prop-types */
  function BlueWalletSelect({ wallets, value, onChange }) {
    return React.createElement(
      View,
      { testID: 'WalletSelect' },
      React.createElement(TouchableOpacity, {
        testID: 'WalletSelectSame',
        accessibilityRole: 'button',
        onPress: () => {
          global.__walletSelectResult = onChange(value);
        },
      }),
      React.createElement(TouchableOpacity, {
        testID: 'WalletSelectMissing',
        accessibilityRole: 'button',
        onPress: () => {
          global.__walletSelectResult = onChange('missing-wallet-id');
        },
      }),
      wallets.map(w =>
        React.createElement(TouchableOpacity, {
          key: w.getID(),
          testID: `WalletSelect-${w.getID()}`,
          accessibilityRole: 'button',
          onPress: () => {
            global.__walletSelectResult = onChange(w.getID());
          },
        }),
      ),
    );
  }
  /* eslint-enable react/prop-types */
  return { ...actual, BlueWalletSelect };
});

const mockSetParams = jest.fn();
const mockPopToTop = jest.fn();
const mockPop = jest.fn();
const mockGetParent = jest.fn(() => ({ popToTop: mockPopToTop, pop: mockPop }));
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
const mockReplace = jest.fn();
const mockRouteParams = { walletID: 'spark-receive-1' };
jest.mock('@react-navigation/native', () => {
  const RN = require('react');
  const actual = jest.requireActual('@react-navigation/native');
  return {
    ...actual,
    useRoute: () => ({ params: mockRouteParams }),
    useNavigation: () => ({
      setParams: mockSetParams,
      getParent: mockGetParent,
      navigate: mockNavigate,
      goBack: mockGoBack,
      replace: mockReplace,
    }),
    useTheme: () => require('../../components/themes').BlueDarkTheme,
    useFocusEffect: cb => {
      RN.useEffect(() => {
        const cleanup = cb();
        return typeof cleanup === 'function' ? cleanup : undefined;
      }, [cb]);
    },
  };
});

const mockSdk = {
  getInfo: jest.fn(),
  listPayments: jest.fn(),
  receivePayment: jest.fn(),
  prepareSendPayment: jest.fn(),
  sendPayment: jest.fn(),
  getLightningAddress: jest.fn(),
};

jest.mock('../../api/spark/spark-sdk', () => ({
  isSparkSdkConnected: () => true,
  SparkSessionStaleError: class SparkSessionStaleError extends Error {
    constructor() {
      super('Spark session is no longer the one this call started with');
      this.name = 'SparkSessionStaleError';
    }
  },
  acquireSparkSessionLease: () => ({
    identity: 'pk-receive-1',
    assertLive() {
      this.requireSdk();
    },
    requireSdk: () => mockSdk,
  }),
}));

const mockUseSparkContext = jest.fn();
jest.mock('../../api/spark/contexts/spark.context', () => ({
  useSparkContext: () => mockUseSparkContext(),
}));

const SAMPLE_INVOICE =
  'lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp';

const LNDReceive = require('../../screen/lnd/lndReceive').default;
const LNDCreateInvoice = require('../../screen/lnd/lndCreateInvoice').default;
const { SparkWallet } = require('../../class/wallets/spark-wallet');
const { LightningLdsWallet } = require('../../class/wallets/lightning-lds-wallet');
const { BitcoinUnit, Chain } = require('../../models/bitcoinUnits');
const { BlueStorageContext } = require('../../blue_modules/storage-context');
const loc = require('../../loc').default;
const { formatBalance, formatBalancePlain } = require('../../loc');
const { reportError } = require('../../helpers/errors');
const { __nfc } = require('../../hooks/nfc.hook');
const { Platform, Image, Keyboard, KeyboardAvoidingView, TouchableWithoutFeedback, Alert, Modal } = require('react-native');
const Share = require('react-native-share');
const Lnurl = require('../../class/lnurl').default;
const haptic = require('react-native-haptic-feedback');
const NavigationService = require('../../NavigationService');
const AmountInput = require('../../components/AmountInput').default;
const BoltCard = require('../../class/boltcard').default;
const { BlueDarkTheme } = require('../../components/themes');

function paidUserInvoice() {
  return {
    payment_request: SAMPLE_INVOICE,
    ispaid: true,
    description: 'coffee',
    timestamp: 1700000000,
    expire_time: 3600,
  };
}

function paidPayment() {
  return {
    id: 'recv-1',
    paymentType: PaymentType.Receive,
    status: PaymentStatus.Completed,
    amount: 1000n,
    fees: 0n,
    timestamp: 1700000000n,
    method: {},
    details: {
      tag: PaymentDetails_Tags.Lightning,
      inner: { description: 'coffee', invoice: SAMPLE_INVOICE, destinationPubkey: 'x', htlcDetails: {} },
    },
  };
}

function makeSparkReceiveWallet(id) {
  const wallet = SparkWallet.create('pk-receive-1');
  wallet.getID = () => id;
  return wallet;
}

function makeLdsReceiveWallet(id) {
  return {
    type: LightningLdsWallet.type,
    chain: Chain.OFFCHAIN,
    lnAddress: 'lds@test',
    isPosMode: false,
    getID: () => id,
    getLabel: () => 'Lightning',
    getLnurl: () => 'lnurl',
    addInvoice: jest.fn().mockResolvedValue(SAMPLE_INVOICE),
    decodeInvoice: jest.fn().mockResolvedValue({ payment_hash: 'hash' }),
    getUserInvoices: jest.fn().mockResolvedValue([]),
  };
}

function renderReceive(wallet, extra = {}) {
  mockRouteParams.walletID = wallet.getID();
  return render(
    <BlueStorageContext.Provider
      value={{
        wallets: [wallet],
        saveToDisk: extra.saveToDisk || jest.fn().mockResolvedValue(undefined),
        setSelectedWallet: jest.fn(),
        fetchAndSaveWalletTransactions: jest.fn(),
      }}
    >
      <LNDReceive />
    </BlueStorageContext.Provider>,
  );
}

function renderCreateInvoiceScreen(wallet, extra = {}) {
  const { wallets, saveToDisk, setSelectedWallet, ...routeParams } = extra;
  mockRouteParams.walletID = wallet ? wallet.getID() : extra.walletID;
  Object.assign(mockRouteParams, routeParams);
  return render(
    <BlueStorageContext.Provider
      value={{
        wallets: wallets || (wallet ? [wallet] : []),
        saveToDisk: saveToDisk || jest.fn().mockResolvedValue(undefined),
        setSelectedWallet: setSelectedWallet || jest.fn(),
      }}
    >
      <LNDCreateInvoice />
    </BlueStorageContext.Provider>,
  );
}

async function createInvoice(screen) {
  fireEvent.changeText(screen.getByPlaceholderText('Amount (optional)'), '1000');
  fireEvent(screen.getByPlaceholderText('Amount (optional)'), 'blur');
  await act(async () => {
    await Promise.resolve();
  });
}

const realSetTimeout = global.setTimeout.bind(global);
const realClearTimeout = global.clearTimeout.bind(global);
const realSetInterval = global.setInterval.bind(global);
const realClearInterval = global.clearInterval.bind(global);

const invoiceTimers = {
  now: 0,
  nextHandle: 1,
  timeouts: [],
  intervals: [],
};

function restoreInvoiceTimers() {
  if (global.setTimeout.mockRestore) global.setTimeout.mockRestore();
  if (global.clearTimeout.mockRestore) global.clearTimeout.mockRestore();
  if (global.setInterval.mockRestore) global.setInterval.mockRestore();
  if (global.clearInterval.mockRestore) global.clearInterval.mockRestore();
  invoiceTimers.timeouts = [];
  invoiceTimers.intervals = [];
  invoiceTimers.now = 0;
  invoiceTimers.nextHandle = 1;
}

function installInvoiceTimers() {
  restoreInvoiceTimers();
  jest.spyOn(global, 'setTimeout').mockImplementation((cb, ms = 0, ...args) => {
    if (typeof cb !== 'function' || ms !== 1000) {
      return realSetTimeout(cb, ms, ...args);
    }
    const handle = invoiceTimers.nextHandle++;
    invoiceTimers.timeouts.push({ handle, cb, ms, args, due: invoiceTimers.now + ms });
    return handle;
  });
  jest.spyOn(global, 'clearTimeout').mockImplementation(handle => {
    const before = invoiceTimers.timeouts.length;
    invoiceTimers.timeouts = invoiceTimers.timeouts.filter(t => t.handle !== handle);
    if (invoiceTimers.timeouts.length === before) {
      return realClearTimeout(handle);
    }
  });
  jest.spyOn(global, 'setInterval').mockImplementation((cb, ms = 0, ...args) => {
    if (typeof cb !== 'function' || ms !== 3000) {
      return realSetInterval(cb, ms, ...args);
    }
    const handle = invoiceTimers.nextHandle++;
    invoiceTimers.intervals.push({ handle, cb, ms, args, due: invoiceTimers.now + ms });
    return handle;
  });
  jest.spyOn(global, 'clearInterval').mockImplementation(handle => {
    const before = invoiceTimers.intervals.length;
    invoiceTimers.intervals = invoiceTimers.intervals.filter(t => t.handle !== handle);
    if (invoiceTimers.intervals.length === before) {
      return realClearInterval(handle);
    }
  });
}

function invoiceIntervalCount() {
  return invoiceTimers.intervals.length;
}

async function advanceTimers(ms) {
  const target = invoiceTimers.now + ms;
  await act(async () => {
    let steps = 0;
    while (steps < 100) {
      steps += 1;
      const dueTimeouts = invoiceTimers.timeouts.filter(t => t.due <= target);
      const dueIntervals = invoiceTimers.intervals.filter(t => t.due <= target);
      if (dueTimeouts.length === 0 && dueIntervals.length === 0) {
        break;
      }
      invoiceTimers.now = Math.min(...dueTimeouts.concat(dueIntervals).map(t => t.due));
      for (const t of dueTimeouts) {
        invoiceTimers.timeouts = invoiceTimers.timeouts.filter(x => x.handle !== t.handle);
        t.cb(...t.args);
      }
      for (const t of dueIntervals) {
        t.due += t.ms;
        t.cb(...t.args);
      }
      await Promise.resolve();
      await Promise.resolve();
    }
    invoiceTimers.now = target;
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function assertUnmountClearsInvoicePollTimeout(wallet, getUserInvoices) {
  const screen = renderReceive(wallet);
  await createInvoice(screen);

  const timeoutHandles = invoiceTimers.timeouts.filter(t => t.ms === 1000);
  assert.strictEqual(timeoutHandles.length, 1, 'expected exactly one 1000ms timeout after creating an invoice');

  screen.unmount();

  assert.strictEqual(invoiceTimers.timeouts.filter(t => t.ms === 1000).length, 0);
  assert.strictEqual(invoiceIntervalCount(), 0);

  await advanceTimers(4000);

  assert.strictEqual(invoiceIntervalCount(), 0);
  expect(getUserInvoices).not.toHaveBeenCalled();
}

describe('LNDReceive with SparkWallet', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    installInvoiceTimers();
    __nfc.state.isNfcActive = false;
    global.__walletSelectResult = undefined;
    mockRouteParams.walletID = 'spark-receive-1';
    mockSdk.receivePayment.mockResolvedValue({ paymentRequest: SAMPLE_INVOICE, fee: 0n });
    mockSdk.listPayments.mockResolvedValue({ payments: [] });
    mockUseSparkContext.mockReturnValue({
      isConnected: true,
      isConnecting: false,
      isCreating: false,
      createSparkWallet: jest.fn(),
      outgoingPayment: null,
    });
    Share.open.mockReset();
    Share.open.mockResolvedValue({});
  });

  afterEach(() => {
    restoreInvoiceTimers();
  });

  it('shows the registered Lightning address and does not look up the Spark address', async () => {
    const wallet = makeSparkReceiveWallet('spark-receive-ln');
    wallet.lnAddress = 'spark@test';
    const screen = renderReceive(wallet);

    await waitFor(() => expect(screen.getByText('spark@test')).toBeTruthy());
    expect(screen.getByTestId('QRCode')).toBeTruthy();
    expect(screen.getByPlaceholderText('Amount (optional)')).toBeTruthy();
    expect(mockSdk.receivePayment).not.toHaveBeenCalled();
  });

  it('shows the Spark address while no Lightning address is registered and no amount is entered', async () => {
    const address = 'spark1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsy8n8c';
    mockSdk.receivePayment.mockResolvedValue({ paymentRequest: address, fee: 0n });
    const screen = renderReceive(makeSparkReceiveWallet('spark-receive-1'));

    await waitFor(() => expect(screen.getByText(address)).toBeTruthy());
    expect(screen.queryByText(SAMPLE_INVOICE)).toBeNull();
    const method = mockSdk.receivePayment.mock.calls[0][0].paymentMethod;
    assert.strictEqual(method.tag, 'SparkAddress');
  });

  it('falls back to the Spark address on an open screen when the Lightning address is cleared', async () => {
    const address = 'spark1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqsy8n8c';
    mockSdk.receivePayment.mockResolvedValue({ paymentRequest: address, fee: 0n });
    const wallet = makeSparkReceiveWallet('spark-receive-cleared');
    wallet.lnAddress = 'old@old.example';
    const screen = renderReceive(wallet);
    await waitFor(() => expect(screen.getByText('old@old.example')).toBeTruthy());
    expect(mockSdk.receivePayment).not.toHaveBeenCalled();

    wallet.lnAddress = undefined;
    await act(async () => {
      screen.rerender(
        <BlueStorageContext.Provider
          value={{
            wallets: [wallet],
            saveToDisk: jest.fn().mockResolvedValue(undefined),
            setSelectedWallet: jest.fn(),
            fetchAndSaveWalletTransactions: jest.fn(),
          }}
        >
          <LNDReceive />
        </BlueStorageContext.Provider>,
      );
    });

    await waitFor(() => expect(screen.getByText(address)).toBeTruthy());
    expect(screen.queryByText('old@old.example')).toBeNull();
  });

  it('retries Spark address lookup when the app connection becomes ready', async () => {
    const wallet = makeSparkReceiveWallet('spark-receive-connect-later');
    const storage = {
      wallets: [wallet],
      saveToDisk: jest.fn().mockResolvedValue(undefined),
      setSelectedWallet: jest.fn(),
      fetchAndSaveWalletTransactions: jest.fn(),
    };
    mockRouteParams.walletID = wallet.getID();
    mockUseSparkContext.mockReturnValue({ isConnected: false });
    const screen = render(
      <BlueStorageContext.Provider value={storage}>
        <LNDReceive />
      </BlueStorageContext.Provider>,
    );

    expect(screen.getByText(loc.wallets.lightning_spark_address_unavailable)).toBeTruthy();
    expect(mockSdk.receivePayment).not.toHaveBeenCalled();
    mockUseSparkContext.mockReturnValue({ isConnected: true });
    await act(async () => {
      screen.rerender(
        <BlueStorageContext.Provider value={storage}>
          <LNDReceive />
        </BlueStorageContext.Provider>,
      );
    });

    await waitFor(() => expect(mockSdk.receivePayment).toHaveBeenCalled());
  });

  it('retries Spark address lookup after a transient failure', async () => {
    const wallet = makeSparkReceiveWallet('spark-receive-retry');
    const addressError = new Error('transient SDK failure');
    wallet.getSparkAddress = jest.fn().mockRejectedValueOnce(addressError).mockResolvedValue('spark1retry');
    const screen = renderReceive(wallet);

    await waitFor(() => expect(screen.getByText(loc.wallets.lightning_spark_address_unavailable)).toBeTruthy());
    expect(reportError).toHaveBeenCalledWith('lndReceive: Spark address failed', addressError);
    fireEvent.press(screen.getByText(loc.wallets.list_tryagain));
    await waitFor(() => expect(screen.getByText('spark1retry')).toBeTruthy());
    expect(wallet.getSparkAddress).toHaveBeenCalledTimes(2);
  });

  it('ignores a delayed Spark address result after switching wallets', async () => {
    let resolveOldAddress;
    const oldWallet = makeSparkReceiveWallet('spark-receive-old');
    oldWallet.getSparkAddress = jest.fn(
      () =>
        new Promise(resolve => {
          resolveOldAddress = resolve;
        }),
    );
    const newWallet = makeSparkReceiveWallet('spark-receive-new');
    newWallet.getSparkAddress = jest.fn().mockResolvedValue('spark1newwallet');
    const oldStorage = {
      wallets: [oldWallet],
      saveToDisk: jest.fn().mockResolvedValue(undefined),
      setSelectedWallet: jest.fn(),
      fetchAndSaveWalletTransactions: jest.fn(),
    };
    mockRouteParams.walletID = oldWallet.getID();
    const screen = render(
      <BlueStorageContext.Provider value={oldStorage}>
        <LNDReceive />
      </BlueStorageContext.Provider>,
    );
    await waitFor(() => expect(oldWallet.getSparkAddress).toHaveBeenCalled());

    mockRouteParams.walletID = newWallet.getID();
    await act(async () => {
      screen.rerender(
        <BlueStorageContext.Provider value={{ ...oldStorage, wallets: [oldWallet, newWallet] }}>
          <LNDReceive />
        </BlueStorageContext.Provider>,
      );
    });
    await waitFor(() => expect(screen.getByText('spark1newwallet')).toBeTruthy());
    await act(async () => resolveOldAddress('spark1stale'));
    expect(screen.queryByText('spark1stale')).toBeNull();
    expect(screen.getByText('spark1newwallet')).toBeTruthy();
  });

  it("does not show one wallet's invoice after switching to another Lightning wallet", async () => {
    const { BlueCopyTextToClipboard } = require('../../BlueComponents');
    const copyText = screen => screen.UNSAFE_getByType(BlueCopyTextToClipboard).props.text;
    const walletA = makeLdsReceiveWallet('lds-a');
    const walletB = { ...makeLdsReceiveWallet('lds-b'), lnAddress: 'b@test' };
    const storage = {
      wallets: [walletA, walletB],
      saveToDisk: jest.fn().mockResolvedValue(undefined),
      setSelectedWallet: jest.fn(),
      fetchAndSaveWalletTransactions: jest.fn(),
    };
    const receive = () => (
      <BlueStorageContext.Provider value={storage}>
        <LNDReceive />
      </BlueStorageContext.Provider>
    );
    const showWallet = async (screen, id) => {
      mockRouteParams.walletID = id;
      await act(async () => {
        screen.rerender(receive());
      });
    };
    mockRouteParams.walletID = 'lds-a';
    const screen = render(receive());

    await createInvoice(screen);
    await waitFor(() => expect(copyText(screen)).toBe(SAMPLE_INVOICE));
    await showWallet(screen, 'lds-b');
    expect(copyText(screen)).toBe('b@test');

    let resolveLateInvoice;
    walletA.addInvoice = jest.fn(
      () =>
        new Promise(resolve => {
          resolveLateInvoice = resolve;
        }),
    );
    await showWallet(screen, 'lds-a');
    await createInvoice(screen);
    await waitFor(() => expect(walletA.addInvoice).toHaveBeenCalled());
    await showWallet(screen, 'lds-b');
    await act(async () => resolveLateInvoice(SAMPLE_INVOICE));

    expect(copyText(screen)).toBe('b@test');
  });

  it("lets the new wallet create its invoice at once and stays silent about the old wallet's late result", async () => {
    const { BlueCopyTextToClipboard } = require('../../BlueComponents');
    const copyText = screen => screen.UNSAFE_getByType(BlueCopyTextToClipboard).props.text;
    const alertSpy = jest.spyOn(global, 'alert').mockImplementation(() => {});
    const settleOld = [];
    const walletA = makeLdsReceiveWallet('lds-a');
    walletA.addInvoice = jest.fn(
      () =>
        new Promise((resolve, reject) => {
          settleOld.push({ resolve, reject });
        }),
    );
    const walletB = { ...makeLdsReceiveWallet('lds-b'), lnAddress: 'b@test', addInvoice: jest.fn().mockResolvedValue('lnbc-wallet-b') };
    const storage = {
      wallets: [walletA, walletB],
      saveToDisk: jest.fn().mockResolvedValue(undefined),
      setSelectedWallet: jest.fn(),
      fetchAndSaveWalletTransactions: jest.fn(),
    };
    const receive = () => (
      <BlueStorageContext.Provider value={storage}>
        <LNDReceive />
      </BlueStorageContext.Provider>
    );
    const showWallet = async (screen, id) => {
      mockRouteParams.walletID = id;
      await act(async () => {
        screen.rerender(receive());
      });
    };

    try {
      mockRouteParams.walletID = 'lds-a';
      const screen = render(receive());
      await createInvoice(screen);
      await waitFor(() => expect(walletA.addInvoice).toHaveBeenCalledTimes(1));
      await showWallet(screen, 'lds-b');

      await createInvoice(screen);
      await waitFor(() => expect(copyText(screen)).toBe('lnbc-wallet-b'));

      haptic.trigger.mockClear();
      await act(async () => settleOld[0].resolve(SAMPLE_INVOICE));
      await showWallet(screen, 'lds-a');
      await createInvoice(screen);
      await waitFor(() => expect(walletA.addInvoice).toHaveBeenCalledTimes(2));
      await showWallet(screen, 'lds-b');
      await act(async () => settleOld[1].reject(new Error('old wallet failed')));

      expect(haptic.trigger).not.toHaveBeenCalledWith('notificationSuccess', expect.anything());
      expect(haptic.trigger).not.toHaveBeenCalledWith('notificationError', expect.anything());
      expect(alertSpy).not.toHaveBeenCalled();
    } finally {
      alertSpy.mockRestore();
    }
  });

  it('keeps the newer invoice when an older request of the same wallet finishes after a switch away and back', async () => {
    const { BlueCopyTextToClipboard } = require('../../BlueComponents');
    const copyText = screen => screen.UNSAFE_getByType(BlueCopyTextToClipboard).props.text;
    let resolveFirst;
    const walletA = makeLdsReceiveWallet('lds-a');
    walletA.addInvoice = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce('lnbc-a-second');
    const walletB = { ...makeLdsReceiveWallet('lds-b'), lnAddress: 'b@test' };
    const storage = {
      wallets: [walletA, walletB],
      saveToDisk: jest.fn().mockResolvedValue(undefined),
      setSelectedWallet: jest.fn(),
      fetchAndSaveWalletTransactions: jest.fn(),
    };
    const receive = () => (
      <BlueStorageContext.Provider value={storage}>
        <LNDReceive />
      </BlueStorageContext.Provider>
    );
    const showWallet = async (screen, id) => {
      mockRouteParams.walletID = id;
      await act(async () => {
        screen.rerender(receive());
      });
    };
    mockRouteParams.walletID = 'lds-a';
    const screen = render(receive());
    await createInvoice(screen);
    await waitFor(() => expect(walletA.addInvoice).toHaveBeenCalledTimes(1));

    await showWallet(screen, 'lds-b');
    await showWallet(screen, 'lds-a');
    fireEvent.changeText(screen.getByPlaceholderText('Amount (optional)'), '2000');
    fireEvent(screen.getByPlaceholderText('Amount (optional)'), 'blur');
    await waitFor(() => expect(walletA.addInvoice).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(copyText(screen)).toBe('lnbc-a-second'));

    await act(async () => resolveFirst(SAMPLE_INVOICE));

    expect(copyText(screen)).toBe('lnbc-a-second');
  });

  it('creates the invoice for the new wallet when the same amount was entered while the old one was still creating', async () => {
    const { BlueCopyTextToClipboard } = require('../../BlueComponents');
    const copyText = screen => screen.UNSAFE_getByType(BlueCopyTextToClipboard).props.text;
    let resolveOldInvoice;
    const walletA = makeLdsReceiveWallet('lds-a');
    walletA.addInvoice = jest.fn(
      () =>
        new Promise(resolve => {
          resolveOldInvoice = resolve;
        }),
    );
    const walletB = { ...makeLdsReceiveWallet('lds-b'), lnAddress: 'b@test', addInvoice: jest.fn().mockResolvedValue('lnbc-wallet-b') };
    walletB.decodeInvoice = jest.fn().mockResolvedValue({ payment_hash: 'hash-b' });
    const storage = {
      wallets: [walletA, walletB],
      saveToDisk: jest.fn().mockResolvedValue(undefined),
      setSelectedWallet: jest.fn(),
      fetchAndSaveWalletTransactions: jest.fn(),
    };
    const receive = () => (
      <BlueStorageContext.Provider value={storage}>
        <LNDReceive />
      </BlueStorageContext.Provider>
    );
    mockRouteParams.walletID = 'lds-a';
    const screen = render(receive());
    await createInvoice(screen);
    await waitFor(() => expect(walletA.addInvoice).toHaveBeenCalled());

    mockRouteParams.walletID = 'lds-b';
    await act(async () => {
      screen.rerender(receive());
    });
    await createInvoice(screen);
    await act(async () => resolveOldInvoice(SAMPLE_INVOICE));

    await waitFor(() => expect(walletB.addInvoice).toHaveBeenCalledWith(1000, ''));
    await waitFor(() => expect(copyText(screen)).toBe('lnbc-wallet-b'));
  });

  it('ignores a delayed Spark address result after the receive screen unmounts', async () => {
    let resolveAddress;
    const wallet = makeSparkReceiveWallet('spark-receive-unmount');
    wallet.getSparkAddress = jest.fn(
      () =>
        new Promise(resolve => {
          resolveAddress = resolve;
        }),
    );
    const saveToDisk = jest.fn().mockResolvedValue(undefined);
    const screen = renderReceive(wallet, { saveToDisk });

    await waitFor(() => expect(wallet.getSparkAddress).toHaveBeenCalled());
    screen.unmount();
    await act(async () => resolveAddress('spark1after-unmount'));
    expect(saveToDisk).not.toHaveBeenCalled();
  });

  it('hides Use Boltcard for Spark and keeps it for an LNDHub invoice', async () => {
    const sparkScreen = renderReceive(makeSparkReceiveWallet('spark-receive-1'));
    await createInvoice(sparkScreen);
    expect(sparkScreen.queryByText('Use Boltcard')).toBeNull();
    sparkScreen.unmount();

    const ldsScreen = renderReceive(makeLdsReceiveWallet('lds-receive-1'));
    await createInvoice(ldsScreen);
    expect(ldsScreen.getByText('Use Boltcard')).toBeTruthy();
  });

  it('offers Boltcard for a custom LNDHub wallet, as on develop', async () => {
    const previousOS = Platform.OS;
    Platform.OS = 'android';
    try {
      const wallet = { ...makeLdsReceiveWallet('custom-lndhub'), type: 'lightningCustodianWallet' };
      const screen = renderReceive(wallet);
      await createInvoice(screen);
      await waitFor(() => expect(__nfc.startReading).toHaveBeenCalledTimes(1));
      expect(screen.getByText('Use Boltcard')).toBeTruthy();
      screen.unmount();
    } finally {
      Platform.OS = previousOS;
    }
  });

  it('does not start the NFC reader for a Spark wallet on Android', async () => {
    const previousOS = Platform.OS;
    Platform.OS = 'android';
    try {
      const wallet = makeSparkReceiveWallet('spark-receive-nfc');
      const screen = renderReceive(wallet);
      await createInvoice(screen);
      await waitFor(() => expect(mockSdk.receivePayment).toHaveBeenCalled());
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(__nfc.startReading).not.toHaveBeenCalled();
      screen.unmount();
    } finally {
      Platform.OS = previousOS;
    }
  });

  it('starts the NFC reader for an LDS wallet on Android', async () => {
    const previousOS = Platform.OS;
    Platform.OS = 'android';
    try {
      const wallet = makeLdsReceiveWallet('lds-receive-nfc');
      const screen = renderReceive(wallet);
      await createInvoice(screen);
      await waitFor(() => expect(wallet.addInvoice).toHaveBeenCalled());
      await waitFor(() => expect(__nfc.startReading).toHaveBeenCalledTimes(1));
      screen.unmount();
    } finally {
      Platform.OS = previousOS;
    }
  });

  it('starts invoice polling after creating a Spark invoice and marks it paid', async () => {
    const wallet = SparkWallet.create('pk-receive-1');
    wallet.getID = () => 'spark-receive-1';
    wallet.lnAddress = 'spark@test';

    const saveToDisk = jest.fn().mockResolvedValue(undefined);
    const fetchAndSaveWalletTransactions = jest.fn();
    const setSelectedWallet = jest.fn();

    const screen = render(
      <BlueStorageContext.Provider
        value={{
          wallets: [wallet],
          saveToDisk,
          setSelectedWallet,
          fetchAndSaveWalletTransactions,
        }}
      >
        <LNDReceive />
      </BlueStorageContext.Provider>,
    );

    fireEvent.changeText(screen.getByPlaceholderText('Amount (optional)'), '1000');
    fireEvent(screen.getByPlaceholderText('Amount (optional)'), 'blur');

    await act(async () => {
      await Promise.resolve();
    });
    expect(mockSdk.receivePayment).toHaveBeenCalled();

    await advanceTimers(1000);
    expect(mockSdk.listPayments).toHaveBeenCalled();

    mockSdk.listPayments.mockResolvedValue({ payments: [paidPayment()] });

    await advanceTimers(3000);

    expect(screen.getByTestId('SuccessView')).toBeTruthy();
    expect(screen.getByText(loc.send.success_done)).toBeTruthy();
    expect(fetchAndSaveWalletTransactions).toHaveBeenCalledWith('spark-receive-1');
    assert.ok(typeof wallet.getUserInvoices === 'function');
  });

  it('shows the invoice amount on success even if the editor was changed after creating it', async () => {
    const wallet = makeSparkReceiveWallet('spark-receive-1');
    const screen = renderReceive(wallet);
    await createInvoice(screen);
    fireEvent.changeText(screen.getByPlaceholderText('Amount (optional)'), '2000');
    await advanceTimers(1000);
    mockSdk.listPayments.mockResolvedValue({ payments: [paidPayment()] });
    await advanceTimers(3000);

    expect(screen.getByTestId('SuccessView')).toBeTruthy();
    expect(screen.getByText('1000')).toBeTruthy();
    expect(screen.queryByText('2000')).toBeNull();
    expect(screen.getByText(loc.send.success_done)).toBeTruthy();
    screen.unmount();
  });

  it('stops invoice polling when the receive amount is cleared', async () => {
    const wallet = makeSparkReceiveWallet('spark-receive-1');
    const screen = renderReceive(wallet);
    await createInvoice(screen);
    await advanceTimers(1000);
    assert.strictEqual(invoiceIntervalCount(), 1);
    fireEvent.changeText(screen.getByPlaceholderText('Amount (optional)'), '');
    fireEvent(screen.getByPlaceholderText('Amount (optional)'), 'blur');
    await act(async () => {
      await Promise.resolve();
    });
    assert.strictEqual(invoiceIntervalCount(), 0);
    screen.unmount();
  });

  it('does not start an invoice poller for a Spark wallet before an amount is entered', async () => {
    const wallet = makeSparkReceiveWallet('spark-receive-1');
    const getUserInvoices = jest.spyOn(wallet, 'getUserInvoices');
    const screen = renderReceive(wallet);
    await act(async () => {
      await Promise.resolve();
    });
    screen.unmount();
    assert.strictEqual(invoiceTimers.timeouts.filter(t => t.ms === 1000).length, 0);
    expect(getUserInvoices).not.toHaveBeenCalled();
  });

  it('clears the pending poll timeout on unmount so no poller starts (Spark)', async () => {
    const wallet = makeSparkReceiveWallet('spark-receive-1');
    const getUserInvoices = jest.spyOn(wallet, 'getUserInvoices');
    await assertUnmountClearsInvoicePollTimeout(wallet, getUserInvoices);
  });

  it('clears the pending poll timeout on unmount so no poller starts (LNDHub)', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-1');
    await assertUnmountClearsInvoicePollTimeout(wallet, wallet.getUserInvoices);
  });

  it('shows a missing-address state instead of a QR when Spark has no address', async () => {
    mockSdk.receivePayment.mockResolvedValue({ paymentRequest: '', fee: 0n });
    const screen = renderReceive(makeSparkReceiveWallet('spark-receive-1'));
    await waitFor(() => expect(screen.getByText(loc.wallets.lightning_spark_address_unavailable)).toBeTruthy());
    expect(screen.queryByTestId('QRCode')).toBeNull();
  });

  it('defines lightning_spark_address_unavailable in en, de, fr, and it', () => {
    const repoRoot = path.join(__dirname, '..', '..');
    for (const locale of ['en', 'de', 'fr', 'it']) {
      const json = JSON.parse(fs.readFileSync(path.join(repoRoot, `loc/${locale}.json`), 'utf8'));
      assert.strictEqual(typeof json.wallets.lightning_spark_address_unavailable, 'string');
      assert.ok(json.wallets.lightning_spark_address_unavailable.length > 0);
      assert.strictEqual(json.wallets.lightning_spark_receive_lightning, undefined);
      assert.strictEqual(json.wallets.lightning_spark_receive_onchain, undefined);
      assert.strictEqual(json.wallets.lightning_spark_onchain_confirmations, undefined);
      assert.strictEqual(json.wallets.lightning_spark_unclaimed_deposits, undefined);
    }
  });

  it('does not offer on-chain receive on a Spark or an LDS wallet', async () => {
    const sparkScreen = renderReceive(makeSparkReceiveWallet('spark-receive-1'));
    expect(sparkScreen.queryByTestId('SparkReceiveMethodSwitch')).toBeNull();
    expect(sparkScreen.queryByTestId('SparkReceiveOnchain')).toBeNull();
    await waitFor(() => expect(sparkScreen.getByText(SAMPLE_INVOICE)).toBeTruthy());
    sparkScreen.unmount();

    const ldsScreen = renderReceive(makeLdsReceiveWallet('lds-receive-1'));
    expect(ldsScreen.queryByTestId('SparkReceiveMethodSwitch')).toBeNull();
    expect(ldsScreen.queryByTestId('SparkReceiveOnchain')).toBeNull();
  });

  it('clears the loading state and shows the error when addInvoice rejects', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-err');
    wallet.addInvoice.mockRejectedValue(new Error('invoice failed'));
    const alertSpy = jest.spyOn(global, 'alert').mockImplementation(() => {});

    const screen = renderReceive(wallet);
    await createInvoice(screen);
    await act(async () => {
      await Promise.resolve();
    });

    expect(alertSpy).toHaveBeenCalledWith('invoice failed');
    expect(screen.getByTestId('QRCode')).toBeTruthy();
    expect(screen.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(0);
    alertSpy.mockRestore();
  });

  it('reports a failing invoice poll once per generation and ignores later ticks', async () => {
    const pollError = new Error('poll failed');
    const wallet = makeLdsReceiveWallet('lds-receive-poll-err');
    wallet.getUserInvoices.mockImplementation(limit => {
      if (limit === 1) return Promise.resolve([]);
      return Promise.reject(pollError);
    });

    const screen = renderReceive(wallet);
    await createInvoice(screen);
    await advanceTimers(1000);

    for (let tick = 0; tick < 3; tick++) {
      await advanceTimers(3000);
    }

    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith('lndReceive: invoice poll failed', pollError);
    expect(wallet.getUserInvoices.mock.calls.filter(call => call[0] === 20).length).toBe(3);
    screen.unmount();
  });

  it('keeps polling after a rejected tick and still marks a later paid invoice', async () => {
    const pollError = new Error('poll failed');
    const wallet = makeLdsReceiveWallet('lds-receive-poll-recover');
    let pollTicks = 0;
    wallet.getUserInvoices.mockImplementation(limit => {
      if (limit === 1) return Promise.resolve([]);
      pollTicks += 1;
      if (pollTicks === 1) return Promise.reject(pollError);
      return Promise.resolve([paidUserInvoice()]);
    });

    const screen = renderReceive(wallet);
    await createInvoice(screen);
    await advanceTimers(1000);
    await advanceTimers(3000);

    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith('lndReceive: invoice poll failed', pollError);
    expect(screen.queryByTestId('SuccessView')).toBeNull();

    await advanceTimers(3000);

    expect(screen.getByTestId('SuccessView')).toBeTruthy();
    expect(screen.getByText(loc.send.success_done)).toBeTruthy();
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it('starts the invoice poller even when the prefetch rejects', async () => {
    const prefetchError = new Error('prefetch failed');
    const wallet = makeLdsReceiveWallet('lds-receive-prefetch-err');
    wallet.getUserInvoices.mockImplementation(limit => {
      if (limit === 1) return Promise.reject(prefetchError);
      return Promise.resolve([]);
    });
    const screen = renderReceive(wallet);
    await createInvoice(screen);
    await advanceTimers(1000);

    expect(reportError).toHaveBeenCalledWith('lndReceive: prefetch invoices failed', prefetchError);
    assert.strictEqual(invoiceIntervalCount(), 1);

    await advanceTimers(3000);
    expect(wallet.getUserInvoices).toHaveBeenCalledWith(20);
    expect(reportError).toHaveBeenCalledTimes(1);

    screen.unmount();
  });

  it('reports when persisting the created invoice from the timer fails', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-save-err');
    const saveError = new Error('disk full');
    const saveToDisk = jest.fn().mockRejectedValue(saveError);
    const alertSpy = jest.spyOn(global, 'alert').mockImplementation(() => {});
    const scheduled = [];
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout').mockImplementation((cb, ms, ...rest) => {
      if (typeof cb === 'function' && ms === 1000) {
        scheduled.push(cb);
        return 1000;
      }
      return realSetTimeout(cb, ms, ...rest);
    });
    try {
      const screen = renderReceive(wallet, { saveToDisk });
      await createInvoice(screen);
      expect(scheduled).toHaveLength(1);
      await act(async () => {
        await scheduled[0]();
      });
      expect(reportError).toHaveBeenCalledWith('lndReceive: failed to persist invoice', saveError);
      expect(alertSpy).not.toHaveBeenCalled();
      assert.strictEqual(invoiceIntervalCount(), 1);
      screen.unmount();
    } finally {
      setTimeoutSpy.mockRestore();
      alertSpy.mockRestore();
    }
  });

  it('pops to the top of the parent stack from the paid Done button', async () => {
    mockGetParent.mockImplementation(() => ({ popToTop: mockPopToTop, pop: mockPop }));
    const wallet = makeLdsReceiveWallet('spark-receive-1');
    wallet.getUserInvoices.mockImplementation(limit => {
      if (limit === 1) return Promise.resolve([]);
      return Promise.resolve([paidUserInvoice()]);
    });
    const screen = renderReceive(wallet);
    await createInvoice(screen);
    await advanceTimers(1000);
    await advanceTimers(3000);

    fireEvent.press(screen.getByText(loc.send.success_done));
    expect(mockPopToTop).toHaveBeenCalledTimes(1);
  });

  it('does not call popToTop when the parent navigator is missing', async () => {
    mockGetParent.mockReturnValueOnce(undefined);
    const wallet = makeLdsReceiveWallet('spark-receive-1');
    wallet.getUserInvoices.mockImplementation(limit => {
      if (limit === 1) return Promise.resolve([]);
      return Promise.resolve([paidUserInvoice()]);
    });
    const screen = renderReceive(wallet);
    await createInvoice(screen);
    await advanceTimers(1000);
    await advanceTimers(3000);

    fireEvent.press(screen.getByText(loc.send.success_done));
    expect(mockPopToTop).not.toHaveBeenCalled();
    mockGetParent.mockImplementation(() => ({ popToTop: mockPopToTop, pop: mockPop }));
  });

  it('marks an invoice paid even when the paid invoice has no description', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-nodesc');
    wallet.getUserInvoices.mockImplementation(limit => {
      if (limit === 1) return Promise.resolve([]);
      return Promise.resolve([{ ...paidUserInvoice(), description: undefined }]);
    });
    const screen = renderReceive(wallet);
    await createInvoice(screen);
    await advanceTimers(1000);
    await advanceTimers(3000);

    expect(screen.getByTestId('SuccessView')).toBeTruthy();
    expect(screen.getByText(loc.send.success_done)).toBeTruthy();
  });

  it('matches a polled invoice by its decoded payment hash', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-hash-match');
    wallet.decodeInvoice.mockResolvedValue({ payment_hash: 'hash-only' });
    wallet.getUserInvoices.mockImplementation(limit => {
      if (limit === 1) return Promise.resolve([]);
      return Promise.resolve([
        {
          payment_request: 'different-invoice',
          payment_hash: 'hash-only',
          ispaid: true,
          description: 'by hash',
          timestamp: 1700000000,
          expire_time: 3600,
        },
      ]);
    });
    const screen = renderReceive(wallet);
    await createInvoice(screen);
    await advanceTimers(1000);
    await advanceTimers(3000);

    expect(screen.getByTestId('SuccessView')).toBeTruthy();
  });

  it('continues polling when an unrelated paid invoice is returned', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-no-match');
    wallet.decodeInvoice.mockResolvedValue({ payment_hash: 'expected-hash' });
    wallet.getUserInvoices.mockImplementation(limit => {
      if (limit === 1) return Promise.resolve([]);
      return Promise.resolve([
        {
          payment_request: 'different-invoice',
          payment_hash: 'different-hash',
          ispaid: true,
          timestamp: 1700000000,
          expire_time: 3600,
        },
      ]);
    });
    const screen = renderReceive(wallet);
    await createInvoice(screen);
    await advanceTimers(1000);
    await advanceTimers(3000);

    expect(screen.queryByTestId('SuccessView')).toBeNull();
    expect(wallet.getUserInvoices.mock.calls.filter(([limit]) => limit === 20)).toHaveLength(1);
    await advanceTimers(3000);
    expect(wallet.getUserInvoices.mock.calls.filter(([limit]) => limit === 20)).toHaveLength(2);
    screen.unmount();
  });

  it('creates a new invoice when the polled invoice has expired', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-expired');
    let addCalls = 0;
    wallet.addInvoice.mockImplementation(async () => {
      addCalls += 1;
      return addCalls === 1 ? SAMPLE_INVOICE : 'lnbc-replacement';
    });
    wallet.getUserInvoices.mockImplementation(limit => {
      if (limit === 1) return Promise.resolve([]);
      return Promise.resolve([
        {
          payment_request: SAMPLE_INVOICE,
          ispaid: false,
          timestamp: 1,
          expire_time: 1,
        },
      ]);
    });
    const screen = renderReceive(wallet);
    await createInvoice(screen);
    await advanceTimers(1000);
    await advanceTimers(3000);
    await act(async () => {
      await Promise.resolve();
    });

    expect(wallet.addInvoice).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('SuccessView')).toBeNull();
  });

  it('ignores a poll result after the poller generation has been cancelled', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-stale-poll');
    let resolvePoll;
    wallet.getUserInvoices.mockImplementation(limit => {
      if (limit === 1) return Promise.resolve([]);
      return new Promise(resolve => {
        resolvePoll = resolve;
      });
    });
    const screen = renderReceive(wallet);
    await createInvoice(screen);
    await advanceTimers(1000);
    await advanceTimers(3000);

    screen.unmount();
    await act(async () => {
      resolvePoll([paidUserInvoice()]);
      await Promise.resolve();
    });

    expect(reportError).not.toHaveBeenCalled();
  });

  it('ignores a poll error after the poller generation has been cancelled', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-stale-err');
    let rejectPoll;
    wallet.getUserInvoices.mockImplementation(limit => {
      if (limit === 1) return Promise.resolve([]);
      return new Promise((_resolve, reject) => {
        rejectPoll = reject;
      });
    });
    const screen = renderReceive(wallet);
    await createInvoice(screen);
    await advanceTimers(1000);
    await advanceTimers(3000);

    screen.unmount();
    await act(async () => {
      rejectPoll(new Error('late poll'));
      await Promise.resolve();
    });

    expect(reportError).not.toHaveBeenCalled();
  });

  it('skips a poll tick while a previous tick is still in flight', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-overlap');
    let resolvePoll;
    let pollStarts = 0;
    wallet.getUserInvoices.mockImplementation(limit => {
      if (limit === 1) return Promise.resolve([]);
      pollStarts += 1;
      return new Promise(resolve => {
        resolvePoll = resolve;
      });
    });
    const screen = renderReceive(wallet);
    await createInvoice(screen);
    await advanceTimers(1000);
    await advanceTimers(3000);
    expect(pollStarts).toBe(1);

    await advanceTimers(3000);
    expect(pollStarts).toBe(1);

    await act(async () => {
      resolvePoll([]);
      await Promise.resolve();
    });
    await advanceTimers(3000);
    expect(pollStarts).toBe(2);
    screen.unmount();
  });

  it('ignores a prefetch that finishes after unmount', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-stale-prefetch');
    const saveToDisk = jest.fn().mockResolvedValue(undefined);
    let resolvePrefetch;
    wallet.getUserInvoices.mockImplementation(limit => {
      if (limit === 1) {
        return new Promise(resolve => {
          resolvePrefetch = resolve;
        });
      }
      return Promise.resolve([]);
    });
    const screen = renderReceive(wallet, { saveToDisk });
    await createInvoice(screen);
    await advanceTimers(1000);
    screen.unmount();

    await act(async () => {
      resolvePrefetch([]);
      await Promise.resolve();
    });

    assert.strictEqual(invoiceIntervalCount(), 0);
    expect(saveToDisk).not.toHaveBeenCalled();
  });

  it('creates an invoice with the typed description when the description field blurs', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-desc-blur');
    const screen = renderReceive(wallet);
    fireEvent.changeText(screen.getByPlaceholderText('Amount (optional)'), '1000');
    fireEvent.changeText(screen.getByPlaceholderText(`${loc.receive.details_label} (optional)`), 'coffee');
    fireEvent(screen.getByPlaceholderText(`${loc.receive.details_label} (optional)`), 'blur');
    await act(async () => {
      await Promise.resolve();
    });

    expect(wallet.addInvoice).toHaveBeenCalledWith(1000, 'coffee');
  });

  it('coalesces an amount-to-description field change into one invoice with the latest values', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-field-sequence');
    const screen = renderReceive(wallet);
    const amountInput = screen.getByPlaceholderText('Amount (optional)');
    const descriptionInput = screen.getByPlaceholderText(`${loc.receive.details_label} (optional)`);

    await act(async () => {
      fireEvent.changeText(amountInput, '1000');
      fireEvent(amountInput, 'focus');
      fireEvent(amountInput, 'blur');
      fireEvent(descriptionInput, 'focus');
      fireEvent.changeText(descriptionInput, 'coffee');
      fireEvent(descriptionInput, 'blur');
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(wallet.addInvoice).toHaveBeenCalledTimes(1);
    expect(wallet.addInvoice).toHaveBeenCalledWith(1000, 'coffee');
  });

  it('does not create an invoice when the amount is empty', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-zero');
    const screen = renderReceive(wallet);
    fireEvent(screen.getByPlaceholderText('Amount (optional)'), 'blur');
    await act(async () => {
      await Promise.resolve();
    });

    expect(wallet.addInvoice).not.toHaveBeenCalled();
    expect(screen.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(0);
  });

  it('does not start a second invoice create while one is already in flight', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-inflight');
    let resolveInvoice;
    wallet.addInvoice.mockImplementation(
      () =>
        new Promise(resolve => {
          resolveInvoice = resolve;
        }),
    );
    const screen = renderReceive(wallet);
    fireEvent.changeText(screen.getByPlaceholderText('Amount (optional)'), '1000');
    fireEvent(screen.getByPlaceholderText('Amount (optional)'), 'blur');
    fireEvent.press(screen.getByText(loc.send.input_done));
    await act(async () => {
      await Promise.resolve();
    });

    expect(wallet.addInvoice).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveInvoice(SAMPLE_INVOICE);
      await Promise.resolve();
    });
  });

  it('queues the latest field values until the current invoice finishes', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-loading-guard');
    let resolveFirstInvoice;
    let resolveSecondInvoice;
    wallet.addInvoice
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveFirstInvoice = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveSecondInvoice = resolve;
          }),
      );
    const screen = renderReceive(wallet);
    const amountInput = screen.getByPlaceholderText('Amount (optional)');
    const descriptionInput = screen.getByPlaceholderText(`${loc.receive.details_label} (optional)`);

    fireEvent.changeText(amountInput, '1000');
    fireEvent(amountInput, 'blur');
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(wallet.addInvoice).toHaveBeenCalledTimes(1);
    fireEvent.changeText(descriptionInput, 'coffee');
    fireEvent(descriptionInput, 'blur');
    await act(async () => {
      await Promise.resolve();
    });
    expect(wallet.addInvoice).toHaveBeenCalledTimes(1);
    resolveFirstInvoice(SAMPLE_INVOICE);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(wallet.addInvoice).toHaveBeenCalledTimes(2);
    expect(wallet.addInvoice).toHaveBeenNthCalledWith(2, 1000, 'coffee');
    resolveSecondInvoice(SAMPLE_INVOICE);
    await act(async () => {
      await Promise.resolve();
    });
    screen.unmount();
  });

  it('regenerates with the latest values after a field change while invoice creation is in flight', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-inflight-field-change');
    let resolveFirstInvoice;
    wallet.addInvoice
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveFirstInvoice = resolve;
          }),
      )
      .mockResolvedValueOnce(SAMPLE_INVOICE);
    const screen = renderReceive(wallet);
    const amountInput = screen.getByPlaceholderText('Amount (optional)');
    const descriptionInput = screen.getByPlaceholderText(`${loc.receive.details_label} (optional)`);

    fireEvent.changeText(amountInput, '1000');
    fireEvent(amountInput, 'blur');
    await waitFor(() => expect(wallet.addInvoice).toHaveBeenCalledWith(1000, ''));

    fireEvent.changeText(descriptionInput, 'coffee');
    fireEvent(descriptionInput, 'blur');
    await act(async () => {
      await Promise.resolve();
    });
    expect(wallet.addInvoice).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirstInvoice('first-invoice');
      await Promise.resolve();
    });

    await waitFor(() => expect(wallet.addInvoice).toHaveBeenCalledTimes(2));
    expect(wallet.addInvoice).toHaveBeenLastCalledWith(1000, 'coffee');
    await waitFor(() => expect(screen.getByText(SAMPLE_INVOICE)).toBeTruthy());
  });

  it('does not start polling an older invoice once a newer request for the same wallet has begun', async () => {
    installInvoiceTimers();
    try {
      const wallet = makeLdsReceiveWallet('lds-receive-superseded-poll');
      let resolveFirstInvoice;
      wallet.addInvoice
        .mockImplementationOnce(
          () =>
            new Promise(resolve => {
              resolveFirstInvoice = resolve;
            }),
        )
        .mockImplementationOnce(() => new Promise(() => {}));
      const saveToDisk = jest.fn().mockResolvedValue(undefined);
      const screen = renderReceive(wallet, { saveToDisk });
      const amountInput = screen.getByPlaceholderText('Amount (optional)');
      const descriptionInput = screen.getByPlaceholderText(`${loc.receive.details_label} (optional)`);

      fireEvent.changeText(amountInput, '1000');
      fireEvent(amountInput, 'blur');
      await waitFor(() => expect(wallet.addInvoice).toHaveBeenCalledTimes(1));
      fireEvent.changeText(descriptionInput, 'coffee');
      fireEvent(descriptionInput, 'blur');
      await act(async () => {
        resolveFirstInvoice('first-invoice');
        await Promise.resolve();
      });
      await waitFor(() => expect(wallet.addInvoice).toHaveBeenCalledTimes(2));

      await advanceTimers(1000);

      expect(invoiceIntervalCount()).toBe(0);
      expect(saveToDisk).not.toHaveBeenCalled();
    } finally {
      restoreInvoiceTimers();
    }
  });

  it('does not keep showing the previous invoice when a new request for other values fails', async () => {
    const { BlueCopyTextToClipboard } = require('../../BlueComponents');
    const copyText = screen => screen.UNSAFE_getByType(BlueCopyTextToClipboard).props.text;
    const alertSpy = jest.spyOn(global, 'alert').mockImplementation(() => {});
    try {
      const wallet = makeLdsReceiveWallet('lds-receive-failed-regeneration');
      wallet.addInvoice.mockResolvedValueOnce(SAMPLE_INVOICE).mockRejectedValueOnce(new Error('node offline'));
      const screen = renderReceive(wallet);
      await createInvoice(screen);
      await waitFor(() => expect(copyText(screen)).toBe(SAMPLE_INVOICE));

      fireEvent.changeText(screen.getByPlaceholderText('Amount (optional)'), '2000');
      fireEvent(screen.getByPlaceholderText('Amount (optional)'), 'blur');
      await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('node offline'));

      expect(copyText(screen)).toBe('lds@test');
    } finally {
      alertSpy.mockRestore();
    }
  });

  it('alerts the string form of a non-Error addInvoice rejection', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-string-err');
    wallet.addInvoice.mockRejectedValue('nope');
    const alertSpy = jest.spyOn(global, 'alert').mockImplementation(() => {});
    const screen = renderReceive(wallet);
    await createInvoice(screen);
    await act(async () => {
      await Promise.resolve();
    });

    expect(alertSpy).toHaveBeenCalledWith('nope');
    alertSpy.mockRestore();
  });

  it('stops an active NFC reader before creating an invoice', async () => {
    __nfc.state.isNfcActive = true;
    const wallet = makeLdsReceiveWallet('lds-receive-nfc-stop');
    const screen = renderReceive(wallet);
    await createInvoice(screen);
    await act(async () => {
      await Promise.resolve();
    });

    expect(__nfc.stopReading).toHaveBeenCalled();
  });

  it('alerts when a Boltcard withdraw reports an error', async () => {
    const previousOS = Platform.OS;
    Platform.OS = 'android';
    const alertSpy = jest.spyOn(global, 'alert').mockImplementation(() => {});
    const widthdraw = jest.spyOn(BoltCard, 'widthdraw').mockResolvedValue({ isError: true, reason: 'card failed' });
    try {
      const wallet = makeLdsReceiveWallet('lds-receive-nfc-err');
      const screen = renderReceive(wallet);
      await createInvoice(screen);
      await waitFor(() => expect(__nfc.startReading).toHaveBeenCalledTimes(1));
      const onRead = __nfc.startReading.mock.calls[0][0];
      await act(async () => {
        await onRead('lnurlw://card.example/withdraw');
      });
      expect(widthdraw).toHaveBeenCalledWith('lnurlw://card.example/withdraw', SAMPLE_INVOICE);
      expect(alertSpy).toHaveBeenCalledWith('card failed');
      expect(__nfc.stopReading).toHaveBeenCalled();
      screen.unmount();
    } finally {
      widthdraw.mockRestore();
      alertSpy.mockRestore();
      Platform.OS = previousOS;
    }
  });

  it('does not alert when a Boltcard withdraw succeeds', async () => {
    const previousOS = Platform.OS;
    Platform.OS = 'android';
    const alertSpy = jest.spyOn(global, 'alert').mockImplementation(() => {});
    const widthdraw = jest.spyOn(BoltCard, 'widthdraw').mockResolvedValue({ isError: false, reason: undefined });
    try {
      const wallet = makeLdsReceiveWallet('lds-receive-nfc-ok');
      const screen = renderReceive(wallet);
      await createInvoice(screen);
      await waitFor(() => expect(__nfc.startReading).toHaveBeenCalledTimes(1));
      const onRead = __nfc.startReading.mock.calls[0][0];
      await act(async () => {
        await onRead('lnurlw://card.example/withdraw');
      });
      expect(widthdraw).toHaveBeenCalled();
      expect(alertSpy).not.toHaveBeenCalled();
      fireEvent(screen.getByPlaceholderText('Amount (optional)'), 'blur');
      await act(async () => {
        await Promise.resolve();
      });
      expect(wallet.addInvoice).toHaveBeenCalledTimes(1);
      screen.unmount();
    } finally {
      widthdraw.mockRestore();
      alertSpy.mockRestore();
      Platform.OS = previousOS;
    }
  });

  it('ignores an NFC payload that is not a Boltcard withdraw URL', async () => {
    const previousOS = Platform.OS;
    Platform.OS = 'android';
    const alertSpy = jest.spyOn(global, 'alert').mockImplementation(() => {});
    const widthdraw = jest.spyOn(BoltCard, 'widthdraw').mockResolvedValue({ isError: false });
    try {
      const wallet = makeLdsReceiveWallet('lds-receive-nfc-skip');
      const screen = renderReceive(wallet);
      await createInvoice(screen);
      await waitFor(() => expect(__nfc.startReading).toHaveBeenCalledTimes(1));
      const onRead = __nfc.startReading.mock.calls[0][0];
      await act(async () => {
        await onRead('https://example.com/not-a-card');
      });
      expect(widthdraw).not.toHaveBeenCalled();
      expect(alertSpy).not.toHaveBeenCalled();
      screen.unmount();
    } finally {
      widthdraw.mockRestore();
      alertSpy.mockRestore();
      Platform.OS = previousOS;
    }
  });

  it('starts the iOS NFC reader from Use Boltcard and stops a previous session first', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-ios-nfc');
    const screen = renderReceive(wallet);
    await createInvoice(screen);
    expect(screen.getByText('Use Boltcard')).toBeTruthy();

    __nfc.state.isNfcActive = true;
    screen.rerender(
      <BlueStorageContext.Provider
        value={{
          wallets: [wallet],
          saveToDisk: jest.fn().mockResolvedValue(undefined),
          setSelectedWallet: jest.fn(),
          fetchAndSaveWalletTransactions: jest.fn(),
        }}
      >
        <LNDReceive />
      </BlueStorageContext.Provider>,
    );

    fireEvent.press(screen.getByText('Use Boltcard'));
    expect(__nfc.stopReading).toHaveBeenCalled();
    expect(__nfc.startReading).toHaveBeenCalledTimes(1);
  });

  it('shares an empty message when the Lightning copy text is missing', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-noshare');
    wallet.lnAddress = undefined;
    const screen = renderReceive(wallet);
    expect(screen.getByTestId('QRCode')).toBeTruthy();

    const shareIcon = screen.UNSAFE_getAllByType(Image).find(node => node.props.resizeMode === 'stretch');
    fireEvent.press(shareIcon.parent);
    await act(async () => {
      await Promise.resolve();
    });
    expect(Share.open).toHaveBeenCalledWith({ message: '' });
  });

  it('shares the invoice once one has been created', async () => {
    const wallet = makeLdsReceiveWallet('lds-receive-share-inv');
    const screen = renderReceive(wallet);
    await createInvoice(screen);
    await act(async () => {
      await Promise.resolve();
    });

    const shareIcon = screen.UNSAFE_getAllByType(Image).find(node => node.props.resizeMode === 'stretch');
    fireEvent.press(shareIcon.parent);
    await act(async () => {
      await Promise.resolve();
    });
    expect(Share.open).toHaveBeenCalledWith({ message: SAMPLE_INVOICE });
  });

  it('returns ReceiveDetails when the selected wallet is on-chain', () => {
    const spark = makeSparkReceiveWallet('spark-receive-1');
    const onchain = {
      type: 'HDsegwitBech32',
      chain: Chain.ONCHAIN,
      getID: () => 'onchain-1',
      getLabel: () => 'Onchain',
    };
    mockRouteParams.walletID = spark.getID();
    const screen = render(
      <BlueStorageContext.Provider
        value={{
          wallets: [spark, onchain],
          saveToDisk: jest.fn().mockResolvedValue(undefined),
          setSelectedWallet: jest.fn(),
          fetchAndSaveWalletTransactions: jest.fn(),
        }}
      >
        <LNDReceive />
      </BlueStorageContext.Provider>,
    );

    fireEvent.press(screen.getByTestId('WalletSelect-onchain-1'));
    expect(global.__walletSelectResult).toEqual({ name: 'ReceiveDetails', params: { walletID: 'onchain-1' } });
    expect(mockSetParams).not.toHaveBeenCalled();
  });

  it('updates the route when switching to another Lightning wallet', () => {
    const spark = makeSparkReceiveWallet('spark-receive-1');
    const other = makeLdsReceiveWallet('lds-other');
    mockRouteParams.walletID = spark.getID();
    const screen = render(
      <BlueStorageContext.Provider
        value={{
          wallets: [spark, other],
          saveToDisk: jest.fn().mockResolvedValue(undefined),
          setSelectedWallet: jest.fn(),
          fetchAndSaveWalletTransactions: jest.fn(),
        }}
      >
        <LNDReceive />
      </BlueStorageContext.Provider>,
    );

    fireEvent.press(screen.getByTestId('WalletSelect-lds-other'));
    expect(mockSetParams).toHaveBeenCalledWith({ walletID: 'lds-other' });
    expect(global.__walletSelectResult).toBeUndefined();
  });

  it('does nothing when the selected wallet is the current one', () => {
    const screen = renderReceive(makeSparkReceiveWallet('spark-receive-1'));
    fireEvent.press(screen.getByTestId('WalletSelectSame'));
    expect(mockSetParams).not.toHaveBeenCalled();
    expect(global.__walletSelectResult).toBeUndefined();
  });

  it('does nothing when the selected wallet id is not in the wallet list', () => {
    const screen = renderReceive(makeSparkReceiveWallet('spark-receive-1'));
    fireEvent.press(screen.getByTestId('WalletSelectMissing'));
    expect(mockSetParams).not.toHaveBeenCalled();
    expect(global.__walletSelectResult).toBeUndefined();
  });

  it('does nothing when the current wallet is missing and the same undefined id is selected again', () => {
    mockRouteParams.walletID = 'absent';
    const screen = render(
      <BlueStorageContext.Provider
        value={{
          wallets: [makeSparkReceiveWallet('spark-receive-1')],
          saveToDisk: jest.fn().mockResolvedValue(undefined),
          setSelectedWallet: jest.fn(),
          fetchAndSaveWalletTransactions: jest.fn(),
        }}
      >
        <LNDReceive />
      </BlueStorageContext.Provider>,
    );
    fireEvent.press(screen.getByTestId('WalletSelectSame'));
    expect(mockSetParams).not.toHaveBeenCalled();
  });

  it('cycles the amount unit from sats to the local currency symbol', () => {
    const screen = renderReceive(makeLdsReceiveWallet('lds-receive-1'));
    expect(screen.queryByText('$')).toBeNull();
    fireEvent.press(screen.getByLabelText(loc._.change_input_currency));
    expect(screen.getByText('$')).toBeTruthy();
  });

  it('dismisses the keyboard when the screen background is pressed', () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    const screen = renderReceive(makeSparkReceiveWallet('spark-receive-1'));
    fireEvent.press(screen.UNSAFE_getByType(TouchableWithoutFeedback));
    expect(dismiss).toHaveBeenCalled();
    dismiss.mockRestore();
  });

  it('titles the navigation header Receive and goes back from the close button', () => {
    const goBack = jest.fn();
    const options = LNDReceive.navigationOptions(BlueDarkTheme)({
      navigation: { goBack, getParent: () => ({ popToTop: jest.fn() }) },
      route: {},
    });
    expect(options.title).toBe(loc.receive.header);
    const close = render(options.headerRight());
    fireEvent.press(close.getByTestId('NavigationCloseButton'));
    expect(goBack).toHaveBeenCalled();
    close.unmount();
  });

  it('exposes LNDReceive as the route name', () => {
    expect(LNDReceive.routeName).toBe('LNDReceive');
  });

  it('selects the route wallet when the displayed wallet reports a different id', () => {
    let calls = 0;
    const displayed = makeSparkReceiveWallet('displayed');
    displayed.getID = () => {
      calls += 1;
      return calls === 1 ? 'spark-receive-1' : 'stale-id';
    };
    const matching = makeSparkReceiveWallet('spark-receive-1');
    const setSelectedWallet = jest.fn();
    mockRouteParams.walletID = 'spark-receive-1';
    render(
      <BlueStorageContext.Provider
        value={{
          wallets: [displayed, matching],
          saveToDisk: jest.fn().mockResolvedValue(undefined),
          setSelectedWallet,
          fetchAndSaveWalletTransactions: jest.fn(),
        }}
      >
        <LNDReceive />
      </BlueStorageContext.Provider>,
    );

    expect(setSelectedWallet).toHaveBeenCalledWith('spark-receive-1');
  });

  it('does not select a wallet when the route id is missing after a stale displayed wallet', () => {
    let calls = 0;
    const displayed = makeSparkReceiveWallet('displayed');
    displayed.getID = () => {
      calls += 1;
      return calls === 1 ? 'spark-receive-1' : 'stale-id';
    };
    const setSelectedWallet = jest.fn();
    mockRouteParams.walletID = 'spark-receive-1';
    render(
      <BlueStorageContext.Provider
        value={{
          wallets: [displayed],
          saveToDisk: jest.fn().mockResolvedValue(undefined),
          setSelectedWallet,
          fetchAndSaveWalletTransactions: jest.fn(),
        }}
      >
        <LNDReceive />
      </BlueStorageContext.Provider>,
    );

    expect(setSelectedWallet).not.toHaveBeenCalled();
  });
});

describe('LNDCreateInvoice with SparkWallet', () => {
  const WITHDRAW_URL = 'https://lnurl.example.com/withdraw';

  function makeCreateWallet(id = 'spark-create-invoice-1') {
    const wallet = SparkWallet.create('pk-receive-1');
    wallet.getID = () => id;
    wallet.setUserHasSavedExport(true);
    wallet.lnAddress = 'spark@test';
    wallet.addInvoice = jest.fn().mockResolvedValue(SAMPLE_INVOICE);
    wallet.decodeInvoice = jest.fn().mockResolvedValue({ payment_hash: 'ph-1' });
    wallet.fetchUserInvoices = jest.fn().mockResolvedValue(undefined);
    return wallet;
  }

  async function expectSparkCreates(wallet, amountSats) {
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('LNDViewInvoice', { invoice: SAMPLE_INVOICE, walletID: wallet.getID() }));
    expect(Number(wallet.addInvoice.mock.calls[0][0])).toBe(amountSats);
    expect(Alert.alert).not.toHaveBeenCalled();
  }

  function withdrawCallbackCalls() {
    return global.fetch.mock.calls.map(call => String(call[0])).filter(url => url.includes('k1='));
  }

  function withdrawPayload(overrides = {}) {
    return {
      tag: Lnurl.TAG_WITHDRAW_REQUEST,
      k1: 'k1-secret',
      callback: 'https://lnurl.example.com/cb',
      minWithdrawable: 100_000,
      maxWithdrawable: 5_000_000,
      defaultDescription: 'withdraw',
      ...overrides,
    };
  }

  function jsonResponse(body, status = 200) {
    return {
      status,
      json: async () => body,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    global.__walletSelectResult = undefined;
    mockRouteParams.walletID = 'spark-create-invoice-1';
    delete mockRouteParams.uri;
    AmountInput.conversionCache = {};
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    jest.spyOn(NavigationService, 'navigate').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('offers no QR, copy or share when the wallet has no Lightning address', async () => {
    const wallet = SparkWallet.create('pk-receive-1');
    wallet.getID = () => 'spark-create-invoice-1';
    wallet.setUserHasSavedExport(true);
    assert.strictEqual(wallet.lnAddress, undefined);

    const screen = renderCreateInvoiceScreen(wallet);
    await waitFor(() => screen.getByText(loc.receive.details_setAmount));

    expect(screen.queryByTestId('QRCode')).toBeNull();
    expect(screen.queryByText('this is a QR code')).toBeNull();
    expect(screen.UNSAFE_queryAllByType(require('../../BlueComponents').BlueCopyTextToClipboard)).toHaveLength(0);
    expect(screen.queryByText(loc.receive.details_share)).toBeNull();
  });

  it('renders the Lightning address QR and copyable text', async () => {
    const wallet = makeCreateWallet();
    const screen = renderCreateInvoiceScreen(wallet);

    await waitFor(() => screen.getByTestId('QRCode'));
    expect(screen.getByText('spark@test')).toBeTruthy();
  });

  it('goes back and alerts when no Lightning wallet is available', () => {
    renderCreateInvoiceScreen(null, { walletID: 'missing', wallets: [] });

    expect(mockGoBack).toHaveBeenCalledTimes(1);
    expect(haptic.trigger).toHaveBeenCalledWith('notificationError', { ignoreAndroidSystemSettings: false });
    expect(Alert.alert).toHaveBeenCalledWith(loc.alert.default, loc.wallets.add_ln_wallet_first);
  });

  it('falls back to BTC when the wallet has no preferred unit', async () => {
    const wallet = makeCreateWallet();
    wallet.getPreferredBalanceUnit = () => undefined;
    const screen = renderCreateInvoiceScreen(wallet);

    await waitFor(() => screen.getByText(loc.receive.details_setAmount));
    fireEvent.press(screen.getByTestId('SetCustomAmountButton'));
    expect(screen.getByText(' ' + loc.units[BitcoinUnit.BTC])).toBeTruthy();
  });

  it('reports when preparing receive details fails', async () => {
    const wallet = makeCreateWallet();
    const saveError = new Error('disk full');
    const saveToDisk = jest.fn().mockRejectedValue(saveError);
    renderCreateInvoiceScreen(wallet, { saveToDisk });

    await waitFor(() => expect(reportError).toHaveBeenCalledWith('lndCreateInvoice: failed to prepare receive details', saveError));
  });

  it('creates a Spark invoice from the custom amount modal', async () => {
    const wallet = makeCreateWallet();
    const screen = renderCreateInvoiceScreen(wallet);

    await waitFor(() => screen.getByTestId('SetCustomAmountButton'));
    fireEvent.press(screen.getByTestId('SetCustomAmountButton'));
    fireEvent.changeText(screen.getByTestId('BitcoinAmountInput'), '1000');
    fireEvent.changeText(screen.getByPlaceholderText(loc.receive.details_label), 'coffee');
    await act(async () => {
      fireEvent.press(screen.getByTestId('CustomAmountSaveButton'));
      await Promise.resolve();
    });

    await expectSparkCreates(wallet, 1000);
    expect(wallet.addInvoice).toHaveBeenCalledWith(1000, 'coffee');
    expect(haptic.trigger).toHaveBeenCalledWith('notificationSuccess', { ignoreAndroidSystemSettings: false });
  });

  it('converts a BTC custom amount to sats before creating the invoice', async () => {
    const wallet = makeCreateWallet();
    const screen = renderCreateInvoiceScreen(wallet);

    await waitFor(() => screen.getByTestId('SetCustomAmountButton'));
    fireEvent.press(screen.getByTestId('SetCustomAmountButton'));
    fireEvent.press(screen.getByTestId('changeAmountUnitButton'));
    fireEvent.press(screen.getByTestId('changeAmountUnitButton'));
    fireEvent.changeText(screen.getByTestId('BitcoinAmountInput'), '0.001');
    await act(async () => {
      fireEvent.press(screen.getByTestId('CustomAmountSaveButton'));
      await Promise.resolve();
    });

    await expectSparkCreates(wallet, 100_000);
  });

  it('uses cached sats for a LOCAL_CURRENCY custom amount when the cache hits', async () => {
    AmountInput.setCachedSatoshis('12.34', 2500);
    const wallet = makeCreateWallet();
    const screen = renderCreateInvoiceScreen(wallet);

    await waitFor(() => screen.getByTestId('SetCustomAmountButton'));
    fireEvent.press(screen.getByTestId('SetCustomAmountButton'));
    fireEvent.press(screen.getByTestId('changeAmountUnitButton'));
    fireEvent.changeText(screen.getByTestId('BitcoinAmountInput'), '12.34');
    await act(async () => {
      fireEvent.press(screen.getByTestId('CustomAmountSaveButton'));
      await Promise.resolve();
    });

    await expectSparkCreates(wallet, 2500);
  });

  it('falls back to fiatToBTC when a LOCAL_CURRENCY amount is not cached', async () => {
    const wallet = makeCreateWallet();
    const screen = renderCreateInvoiceScreen(wallet);

    await waitFor(() => screen.getByTestId('SetCustomAmountButton'));
    fireEvent.press(screen.getByTestId('SetCustomAmountButton'));
    fireEvent.press(screen.getByTestId('changeAmountUnitButton'));
    fireEvent.changeText(screen.getByTestId('BitcoinAmountInput'), '9.99');
    await act(async () => {
      fireEvent.press(screen.getByTestId('CustomAmountSaveButton'));
      await Promise.resolve();
    });

    const currency = require('../../blue_modules/currency');
    await waitFor(() => expect(wallet.addInvoice).toHaveBeenCalled());
    expect(wallet.addInvoice.mock.calls[0][0]).toBe(currency.btcToSatoshi(currency.fiatToBTC('9.99')));
  });

  it('alerts the addInvoice error and leaves the custom-amount modal usable', async () => {
    const wallet = makeCreateWallet();
    wallet.addInvoice.mockImplementation(() => Promise.reject(new Error('node down')));
    const screen = renderCreateInvoiceScreen(wallet);

    await waitFor(() => screen.getByText(loc.receive.details_setAmount));
    fireEvent.press(screen.getByText(loc.receive.details_setAmount));
    fireEvent.changeText(screen.getByTestId('BitcoinAmountInput'), '1000');
    await act(async () => {
      fireEvent.press(screen.getByTestId('CustomAmountSaveButton'));
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith(loc.alert.default, 'node down'));
    expect(mockNavigate).not.toHaveBeenCalledWith('LNDViewInvoice', expect.anything());
    expect(haptic.trigger).toHaveBeenCalledWith('notificationError', { ignoreAndroidSystemSettings: false });
    // createInvoice does not dismiss the modal on error; SetCustomAmountButton sits
    // behind the open Modal and is not queryable. The Create button in the modal is.
    expect(screen.getByTestId('CustomAmountSaveButton')).toBeTruthy();
  });

  it('refetches and saves the created Spark invoice a second later', async () => {
    const wallet = makeCreateWallet();
    const saveToDisk = jest.fn().mockResolvedValue(undefined);
    const screen = renderCreateInvoiceScreen(wallet, { saveToDisk });

    await waitFor(() => screen.getByTestId('SetCustomAmountButton'));
    fireEvent.press(screen.getByTestId('SetCustomAmountButton'));
    fireEvent.changeText(screen.getByTestId('BitcoinAmountInput'), '1000');
    const scheduled = [];
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout').mockImplementation((cb, ms, ...rest) => {
      if (typeof cb === 'function' && ms === 1000) {
        scheduled.push(cb);
        return 1000;
      }
      return realSetTimeout(cb, ms, ...rest);
    });
    try {
      await act(async () => {
        fireEvent.press(screen.getByTestId('CustomAmountSaveButton'));
        await Promise.resolve();
      });
      await expectSparkCreates(wallet, 1000);
      expect(scheduled).toHaveLength(1);
      await act(async () => {
        await scheduled[0]();
      });
      expect(wallet.fetchUserInvoices).toHaveBeenCalledTimes(1);
      expect(saveToDisk).toHaveBeenCalled();
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it('reports when refetching the created invoice from the timer fails', async () => {
    const wallet = makeCreateWallet();
    const fetchError = new Error('lndhub down');
    wallet.fetchUserInvoices.mockRejectedValue(fetchError);
    const screen = renderCreateInvoiceScreen(wallet);

    await waitFor(() => screen.getByTestId('SetCustomAmountButton'));
    fireEvent.press(screen.getByTestId('SetCustomAmountButton'));
    fireEvent.changeText(screen.getByTestId('BitcoinAmountInput'), '1000');
    const scheduled = [];
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout').mockImplementation((cb, ms, ...rest) => {
      if (typeof cb === 'function' && ms === 1000) {
        scheduled.push(cb);
        return 1000;
      }
      return realSetTimeout(cb, ms, ...rest);
    });
    try {
      await act(async () => {
        fireEvent.press(screen.getByTestId('CustomAmountSaveButton'));
        await Promise.resolve();
      });
      await expectSparkCreates(wallet, 1000);
      expect(scheduled).toHaveLength(1);
      await act(async () => {
        await scheduled[0]();
      });
      expect(reportError).toHaveBeenCalledWith('lndCreateInvoice: failed to persist invoice', fetchError);
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it('shares the Lightning address and swallows a share rejection', async () => {
    Share.open.mockRejectedValueOnce(new Error('share cancelled'));
    const wallet = makeCreateWallet();
    const screen = renderCreateInvoiceScreen(wallet);

    await waitFor(() => screen.getByText(loc.receive.details_share));
    await act(async () => {
      fireEvent.press(screen.getByText(loc.receive.details_share));
      await Promise.resolve();
    });

    expect(Share.open).toHaveBeenCalledWith({ message: 'spark@test' });
    expect(screen.getByText(loc.receive.details_share)).toBeTruthy();
  });

  it('shares the Lightning address when Share.open resolves', async () => {
    Share.open.mockResolvedValueOnce({});
    const wallet = makeCreateWallet();
    const screen = renderCreateInvoiceScreen(wallet);

    await waitFor(() => screen.getByText(loc.receive.details_share));
    await act(async () => {
      fireEvent.press(screen.getByText(loc.receive.details_share));
      await Promise.resolve();
    });

    expect(Share.open).toHaveBeenCalledWith({ message: 'spark@test' });
  });

  it('dismisses the custom amount modal from the Android back handler', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    const wallet = makeCreateWallet();
    const screen = renderCreateInvoiceScreen(wallet);

    await waitFor(() => screen.getByTestId('SetCustomAmountButton'));
    fireEvent.press(screen.getByTestId('SetCustomAmountButton'));
    expect(screen.getByTestId('CustomAmountSaveButton')).toBeTruthy();
    fireEvent(screen.UNSAFE_getByType(Modal), 'requestClose');
    expect(dismiss).toHaveBeenCalled();
  });

  it('dismisses the keyboard from the description field submit', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    const wallet = makeCreateWallet();
    const screen = renderCreateInvoiceScreen(wallet);

    await waitFor(() => screen.getByTestId('SetCustomAmountButton'));
    fireEvent.press(screen.getByTestId('SetCustomAmountButton'));
    fireEvent(screen.getByPlaceholderText(loc.receive.details_label), 'submitEditing');
    expect(dismiss).toHaveBeenCalled();
  });

  it('renders the custom amount modal with android KeyboardAvoidingView and iPad disabled', async () => {
    const previousOS = Platform.OS;
    const isPadDescriptor = Object.getOwnPropertyDescriptor(Platform, 'isPad');
    Platform.OS = 'android';
    Object.defineProperty(Platform, 'isPad', { configurable: true, get: () => true });
    try {
      const wallet = makeCreateWallet();
      const screen = renderCreateInvoiceScreen(wallet);
      await waitFor(() => screen.getByTestId('SetCustomAmountButton'));
      fireEvent.press(screen.getByTestId('SetCustomAmountButton'));
      expect(screen.getByTestId('CustomAmountSaveButton')).toBeTruthy();
      const keyboardAvoidingView = screen.UNSAFE_getByType(KeyboardAvoidingView);
      expect(keyboardAvoidingView.props.enabled).toBe(false);
      expect(keyboardAvoidingView.props.behavior).toBeNull();
    } finally {
      Platform.OS = previousOS;
      Object.defineProperty(Platform, 'isPad', isPadDescriptor);
    }
  });

  it('prompts to save the export and continues on yes', async () => {
    Alert.alert.mockImplementation((title, message, buttons) => {
      if (buttons && buttons[0]) buttons[0].onPress();
    });
    const wallet = makeCreateWallet();
    wallet.setUserHasSavedExport(false);
    const screen = renderCreateInvoiceScreen(wallet);

    await waitFor(() => screen.getByText(loc.receive.details_setAmount));
    expect(Alert.alert).toHaveBeenCalled();
    expect(wallet.getUserHasSavedExport()).toBe(true);
  });

  it('opens wallet export when the backup reminder is declined', () => {
    Alert.alert.mockImplementation((title, message, buttons) => {
      if (buttons && buttons[1]) buttons[1].onPress();
    });
    const wallet = makeCreateWallet();
    wallet.setUserHasSavedExport(false);
    renderCreateInvoiceScreen(wallet);

    expect(mockPop).toHaveBeenCalled();
    expect(NavigationService.navigate).toHaveBeenCalledWith('WalletExportRoot', {
      screen: 'WalletExport',
      params: { walletID: wallet.getID() },
    });
  });

  it('switches the ref to the route wallet when the displayed wallet reports a different id', async () => {
    const displayed = makeCreateWallet('displayed');
    const matching = makeCreateWallet('spark-create-invoice-1');
    const setSelectedWallet = jest.fn();
    mockRouteParams.walletID = 'displayed';
    const screen = render(
      <BlueStorageContext.Provider
        value={{
          wallets: [displayed, matching],
          saveToDisk: jest.fn().mockResolvedValue(undefined),
          setSelectedWallet,
        }}
      >
        <LNDCreateInvoice />
      </BlueStorageContext.Provider>,
    );
    await waitFor(() => screen.getByText(loc.receive.details_setAmount));

    mockRouteParams.walletID = 'spark-create-invoice-1';
    screen.rerender(
      <BlueStorageContext.Provider
        value={{
          wallets: [displayed, matching],
          saveToDisk: jest.fn().mockResolvedValue(undefined),
          setSelectedWallet,
        }}
      >
        <LNDCreateInvoice />
      </BlueStorageContext.Provider>,
    );

    await waitFor(() => expect(setSelectedWallet).toHaveBeenCalledWith('spark-create-invoice-1'));
  });

  it('leaves the current wallet in place when the new route id cannot be found', async () => {
    const wallet = makeCreateWallet();
    const setSelectedWallet = jest.fn();
    mockRouteParams.walletID = wallet.getID();
    const screen = renderCreateInvoiceScreen(wallet, { setSelectedWallet });
    await waitFor(() => screen.getByText(loc.receive.details_setAmount));
    setSelectedWallet.mockClear();

    mockRouteParams.walletID = 'missing-wallet';
    screen.rerender(
      <BlueStorageContext.Provider
        value={{
          wallets: [wallet],
          saveToDisk: jest.fn().mockResolvedValue(undefined),
          setSelectedWallet,
        }}
      >
        <LNDCreateInvoice />
      </BlueStorageContext.Provider>,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(setSelectedWallet).not.toHaveBeenCalledWith('missing-wallet');
  });

  it('ignores a missing wallet pick and hands an on-chain pick to ReceiveDetails', async () => {
    const lightning = makeCreateWallet();
    const onchain = {
      getID: () => 'onchain-1',
      chain: Chain.ONCHAIN,
      getLabel: () => 'Onchain',
    };
    const other = makeCreateWallet('spark-create-2');
    const screen = renderCreateInvoiceScreen(lightning, { wallets: [lightning, other, onchain] });

    await waitFor(() => screen.getByTestId('WalletSelect'));
    fireEvent.press(screen.getByTestId('WalletSelectMissing'));
    assert.strictEqual(global.__walletSelectResult, undefined);

    fireEvent.press(screen.getByTestId('WalletSelect-onchain-1'));
    assert.deepStrictEqual(global.__walletSelectResult, { name: 'ReceiveDetails', params: { walletID: 'onchain-1' } });
  });

  it('updates the route when the picker chooses another Lightning wallet', async () => {
    const lightning = makeCreateWallet();
    const other = makeCreateWallet('spark-create-2');
    const screen = renderCreateInvoiceScreen(lightning, { wallets: [lightning, other] });

    await waitFor(() => screen.getByTestId('WalletSelect-spark-create-2'));
    fireEvent.press(screen.getByTestId('WalletSelect-spark-create-2'));
    expect(mockSetParams).toHaveBeenCalledWith({ walletID: 'spark-create-2' });
  });

  it('navigates to LNURL auth when the scanned tag is login', async () => {
    const loginLnurl = Lnurl.encode('https://example.com/lnurl?tag=login&k1=aa');
    const wallet = makeCreateWallet();
    renderCreateInvoiceScreen(wallet, { uri: loginLnurl, walletID: undefined, wallets: [wallet] });

    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('LnurlAuth', {
        lnurl: loginLnurl,
        walletID: wallet.getID(),
      }),
    );
  });

  it('replaces the screen with ScanLndInvoice when the LNURL is a pay request', async () => {
    const payLnurl = Lnurl.encode(WITHDRAW_URL);
    jest.spyOn(global, 'fetch').mockResolvedValue(jsonResponse({ tag: Lnurl.TAG_PAY_REQUEST }));
    const wallet = makeCreateWallet();
    renderCreateInvoiceScreen(wallet, { uri: payLnurl, walletID: wallet.getID() });

    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith('SendDetailsRoot', {
        screen: 'ScanLndInvoice',
        params: { uri: payLnurl, walletID: wallet.getID() },
      }),
    );
  });

  it('passes the route walletID to ScanLndInvoice when the LNURL is a pay request', async () => {
    const payLnurl = Lnurl.encode(WITHDRAW_URL);
    jest.spyOn(global, 'fetch').mockResolvedValue(jsonResponse({ tag: Lnurl.TAG_PAY_REQUEST }));
    const wallet = makeCreateWallet();
    renderCreateInvoiceScreen(wallet, { uri: payLnurl, walletID: 'route-wallet-id', wallets: [wallet] });

    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith('SendDetailsRoot', {
        screen: 'ScanLndInvoice',
        params: { uri: payLnurl, walletID: 'route-wallet-id' },
      }),
    );
  });

  it('falls back to wallet.current.getID for ScanLndInvoice when the route walletID is missing', async () => {
    const payLnurl = Lnurl.encode(WITHDRAW_URL);
    jest.spyOn(global, 'fetch').mockResolvedValue(jsonResponse({ tag: Lnurl.TAG_PAY_REQUEST }));
    const wallet = makeCreateWallet();
    renderCreateInvoiceScreen(wallet, { uri: payLnurl, walletID: undefined, wallets: [wallet] });

    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith('SendDetailsRoot', {
        screen: 'ScanLndInvoice',
        params: { uri: payLnurl, walletID: wallet.getID() },
      }),
    );
  });

  it('alerts when the LNURL is an onion URL', async () => {
    const onionLnurl = Lnurl.encode('http://abc.onion/withdraw');
    const wallet = makeCreateWallet();
    const screen = renderCreateInvoiceScreen(wallet, { uri: onionLnurl });

    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith(loc.alert.default, loc.settings.tor_unsupported));
    expect(haptic.trigger).toHaveBeenCalledWith('notificationError', { ignoreAndroidSystemSettings: false });
    await waitFor(() => screen.getByText(loc.receive.details_setAmount));
  });

  it('alerts when the LNURL server returns a non-success status', async () => {
    const lnurl = Lnurl.encode(WITHDRAW_URL);
    jest.spyOn(global, 'fetch').mockResolvedValue(jsonResponse('Bad response from server', 500));
    const wallet = makeCreateWallet();
    renderCreateInvoiceScreen(wallet, { uri: lnurl });

    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith(loc.alert.default, 'Bad response from server'));
  });

  it('alerts when the LNURL server replies with status ERROR', async () => {
    const lnurl = Lnurl.encode(WITHDRAW_URL);
    jest.spyOn(global, 'fetch').mockResolvedValue(jsonResponse({ status: 'ERROR', reason: 'nope' }));
    const wallet = makeCreateWallet();
    renderCreateInvoiceScreen(wallet, { uri: lnurl });

    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith(loc.alert.default, 'Reply from server: nope'));
  });

  it('alerts when the LNURL tag is not a withdraw request', async () => {
    const lnurl = Lnurl.encode(WITHDRAW_URL);
    jest.spyOn(global, 'fetch').mockResolvedValue(jsonResponse({ tag: 'channelRequest' }));
    const wallet = makeCreateWallet();
    renderCreateInvoiceScreen(wallet, { uri: lnurl });

    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith(loc.alert.default, 'Unsupported lnurl'));
  });

  it('claims a withdraw with a Spark invoice for the maximum amount', async () => {
    const lnurl = Lnurl.encode(WITHDRAW_URL);
    const payload = withdrawPayload();
    jest.spyOn(global, 'fetch').mockImplementation(async url => {
      if (String(url).includes('k1=')) {
        return jsonResponse({ status: 'OK' });
      }
      return jsonResponse(payload);
    });
    const wallet = makeCreateWallet();
    renderCreateInvoiceScreen(wallet, { uri: lnurl });

    await expectSparkCreates(wallet, 5000);
    expect(withdrawCallbackCalls()).toEqual([`https://lnurl.example.com/cb?k1=k1-secret&pr=${SAMPLE_INVOICE}`]);
  });

  it('appends k1 and the invoice to a withdraw callback that already has a query', async () => {
    const lnurl = Lnurl.encode(WITHDRAW_URL);
    const payload = withdrawPayload({ callback: 'https://lnurl.example.com/cb?foo=1' });
    jest.spyOn(global, 'fetch').mockImplementation(async url => {
      if (String(url).includes('k1=')) {
        return jsonResponse({ status: 'OK' });
      }
      return jsonResponse(payload);
    });
    const wallet = makeCreateWallet();
    renderCreateInvoiceScreen(wallet, { uri: lnurl });

    await expectSparkCreates(wallet, 5000);
    expect(withdrawCallbackCalls()).toEqual([`https://lnurl.example.com/cb?foo=1&k1=k1-secret&pr=${SAMPLE_INVOICE}`]);
  });

  it('alerts a failing withdraw callback and does not show the invoice', async () => {
    const lnurl = Lnurl.encode(WITHDRAW_URL);
    jest.spyOn(global, 'fetch').mockImplementation(async url => {
      if (String(url).includes('k1=')) {
        return jsonResponse('callback failed', 400);
      }
      return jsonResponse(withdrawPayload());
    });
    const wallet = makeCreateWallet();
    renderCreateInvoiceScreen(wallet, { uri: lnurl });

    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith(loc.alert.default, 'callback failed'));
    expect(mockNavigate).not.toHaveBeenCalledWith('LNDViewInvoice', expect.anything());
  });

  it('alerts a withdraw callback that replies with an error', async () => {
    const lnurl = Lnurl.encode(WITHDRAW_URL);
    jest.spyOn(global, 'fetch').mockImplementation(async url => {
      if (String(url).includes('k1=')) {
        return jsonResponse({ status: 'ERROR', reason: 'empty' });
      }
      return jsonResponse(withdrawPayload());
    });
    const wallet = makeCreateWallet();
    renderCreateInvoiceScreen(wallet, { uri: lnurl });

    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith(loc.alert.default, 'Reply from server: empty'));
    expect(mockNavigate).not.toHaveBeenCalledWith('LNDViewInvoice', expect.anything());
  });

  it('alerts the SATS minimum when the custom amount is below the withdraw min', async () => {
    const lnurl = Lnurl.encode(WITHDRAW_URL);
    jest.spyOn(global, 'fetch').mockResolvedValue(jsonResponse(withdrawPayload()));
    const wallet = makeCreateWallet();
    wallet.addInvoice.mockRejectedValue(new Error('skip auto create'));
    const screen = renderCreateInvoiceScreen(wallet, { uri: lnurl });

    await waitFor(() => screen.getByText(loc.receive.details_setAmount));
    fireEvent.press(screen.getByTestId('SetCustomAmountButton'));
    expect(screen.getByTestId('BitcoinAmountInput').props.editable).not.toBe(false);
    fireEvent.changeText(screen.getByTestId('BitcoinAmountInput'), '1');
    await act(async () => {
      fireEvent.press(screen.getByTestId('CustomAmountSaveButton'));
      await Promise.resolve();
    });

    expect(Alert.alert).toHaveBeenCalledWith(loc.alert.default, loc.formatString(loc.receive.minSats, { min: 100 }));
    expect(haptic.trigger).toHaveBeenCalledWith('notificationError', { ignoreAndroidSystemSettings: false });
  });

  it('alerts the SATS maximum when the custom amount is above the withdraw max', async () => {
    const lnurl = Lnurl.encode(WITHDRAW_URL);
    jest.spyOn(global, 'fetch').mockResolvedValue(jsonResponse(withdrawPayload()));
    const wallet = makeCreateWallet();
    wallet.addInvoice.mockRejectedValue(new Error('skip auto create'));
    const screen = renderCreateInvoiceScreen(wallet, { uri: lnurl });

    await waitFor(() => screen.getByText(loc.receive.details_setAmount));
    fireEvent.press(screen.getByTestId('SetCustomAmountButton'));
    fireEvent.changeText(screen.getByTestId('BitcoinAmountInput'), '9000');
    await act(async () => {
      fireEvent.press(screen.getByTestId('CustomAmountSaveButton'));
      await Promise.resolve();
    });

    expect(Alert.alert).toHaveBeenCalledWith(loc.alert.default, loc.formatString(loc.receive.maxSats, { max: 5000 }));
  });

  it('alerts the converted minimum when the unit is not SATS', async () => {
    const lnurl = Lnurl.encode(WITHDRAW_URL);
    const wallet = makeCreateWallet();
    wallet.getPreferredBalanceUnit = () => BitcoinUnit.BTC;
    jest.spyOn(global, 'fetch').mockResolvedValue(jsonResponse(withdrawPayload()));
    renderCreateInvoiceScreen(wallet, { uri: lnurl });

    await waitFor(() =>
      expect(Alert.alert).toHaveBeenCalledWith(
        loc.alert.default,
        loc.formatString(loc.receive.minSatsFull, { min: 100, currency: formatBalance(100, BitcoinUnit.BTC) }),
      ),
    );
  });

  it('alerts the converted maximum when a BTC amount is above the withdraw max', async () => {
    const lnurl = Lnurl.encode(WITHDRAW_URL);
    jest.spyOn(global, 'fetch').mockResolvedValue(jsonResponse(withdrawPayload()));
    const wallet = makeCreateWallet();
    wallet.addInvoice.mockRejectedValue(new Error('skip auto create'));
    const screen = renderCreateInvoiceScreen(wallet, { uri: lnurl });

    await waitFor(() => screen.getByText(loc.receive.details_setAmount));
    fireEvent.press(screen.getByTestId('SetCustomAmountButton'));
    fireEvent.press(screen.getByTestId('changeAmountUnitButton'));
    fireEvent.press(screen.getByTestId('changeAmountUnitButton'));
    fireEvent.changeText(screen.getByTestId('BitcoinAmountInput'), '1');
    await act(async () => {
      fireEvent.press(screen.getByTestId('CustomAmountSaveButton'));
      await Promise.resolve();
    });

    expect(Alert.alert).toHaveBeenCalledWith(
      loc.alert.default,
      loc.formatString(loc.receive.maxSatsFull, { max: 5000, currency: formatBalance(5000, BitcoinUnit.BTC) }),
    );
  });

  it('runs the BTC branch when converting a withdraw amount out of sats', async () => {
    const currency = require('../../blue_modules/currency');
    currency.satoshiToBTC.mockImplementation(sats => Number(sats) / 1e8);
    const lnurl = Lnurl.encode(WITHDRAW_URL);
    const wallet = makeCreateWallet();
    wallet.getPreferredBalanceUnit = () => BitcoinUnit.BTC;
    jest.spyOn(global, 'fetch').mockImplementation(async url => {
      if (String(url).includes('k1=')) return jsonResponse({ status: 'OK' });
      return jsonResponse(withdrawPayload({ minWithdrawable: 0, maxWithdrawable: 5_000_000 }));
    });
    try {
      renderCreateInvoiceScreen(wallet, { uri: lnurl });

      await expectSparkCreates(wallet, 5000);
      expect(currency.satoshiToBTC).toHaveBeenCalledWith('5000');
    } finally {
      currency.satoshiToBTC.mockImplementation(() => 0);
    }
  });

  it('converts the withdraw amount to local currency and caches the sats', async () => {
    const lnurl = Lnurl.encode(WITHDRAW_URL);
    const wallet = makeCreateWallet();
    wallet.getPreferredBalanceUnit = () => BitcoinUnit.LOCAL_CURRENCY;
    jest.spyOn(global, 'fetch').mockImplementation(async url => {
      if (String(url).includes('k1=')) return jsonResponse({ status: 'OK' });
      return jsonResponse(withdrawPayload({ minWithdrawable: 0 }));
    });
    renderCreateInvoiceScreen(wallet, { uri: lnurl });

    await expectSparkCreates(wallet, 5000);
    expect(AmountInput.getCachedSatoshis(formatBalancePlain('5000', BitcoinUnit.LOCAL_CURRENCY))).toBe('5000');
  });

  it('treats a missing minWithdrawable as zero so the max amount is still accepted', async () => {
    const lnurl = Lnurl.encode(WITHDRAW_URL);
    jest.spyOn(global, 'fetch').mockImplementation(async url => {
      if (String(url).includes('k1=')) return jsonResponse({ status: 'OK' });
      return jsonResponse(withdrawPayload({ minWithdrawable: undefined, maxWithdrawable: 5_000_000 }));
    });
    const wallet = makeCreateWallet();
    renderCreateInvoiceScreen(wallet, { uri: lnurl });

    await expectSparkCreates(wallet, 5000);
  });

  it('disables the amount field when the withdraw amount is fixed', async () => {
    const lnurl = Lnurl.encode(WITHDRAW_URL);
    const wallet = makeCreateWallet();
    wallet.addInvoice.mockRejectedValue(new Error('skip auto create'));
    jest.spyOn(global, 'fetch').mockResolvedValue(
      jsonResponse(
        withdrawPayload({
          minWithdrawable: 5_000_000,
          maxWithdrawable: 5_000_000,
        }),
      ),
    );
    const screen = renderCreateInvoiceScreen(wallet, { uri: lnurl });
    await waitFor(() => screen.getByText(loc.receive.details_setAmount));
    fireEvent.press(screen.getByTestId('SetCustomAmountButton'));
    expect(screen.getByTestId('BitcoinAmountInput').props.editable).toBe(false);
  });

  it('titles the navigation header Receive and goes back from the close button', () => {
    const goBack = jest.fn();
    const options = LNDCreateInvoice.navigationOptions(BlueDarkTheme)({
      navigation: { goBack },
      route: {},
    });
    expect(options.title).toBe(loc.receive.header);
    const close = render(options.headerRight());
    fireEvent.press(close.getByTestId('NavigationCloseButton'));
    expect(goBack).toHaveBeenCalled();
    close.unmount();
  });

  it('exposes LNDCreateInvoice as the route name', () => {
    expect(LNDCreateInvoice.routeName).toBe('LNDCreateInvoice');
  });
});
