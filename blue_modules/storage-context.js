import React, { createContext, useCallback, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Alert } from 'react-native';
import ReactNativeHapticFeedback from 'react-native-haptic-feedback';
import { useAsyncStorage } from '@react-native-async-storage/async-storage';
import { FiatUnit } from '../models/fiatUnit';
import { majorTomToGroundControl } from '../blue_modules/notifications';
import { fetch as fetchNetInfo } from '@react-native-community/netinfo';
import { STORAGE_KEY as LOC_STORAGE_KEY } from '../loc';
const BlueApp = require('../BlueApp');
const BlueElectrum = require('./BlueElectrum');
const currency = require('../blue_modules/currency');
const A = require('../blue_modules/analytics');
const { rollbackWalletIfSaveFailed, snapshotWalletRefreshState, runWalletExclusive } = require('./storage-context-helpers');

const _lastTimeTriedToRefetchWallet = {}; // hashmap of timestamps we _started_ refetching some wallet

export const WalletTransactionsStatus = { NONE: false, ALL: true };
export const BlueStorageContext = createContext();
export const BlueStorageProvider = ({ children }) => {
  const [wallets, setWallets] = useState([]);
  const [selectedWallet, setSelectedWallet] = useState('');
  const [walletTransactionUpdateStatus, setWalletTransactionUpdateStatus] = useState(WalletTransactionsStatus.NONE);
  const [walletsInitialized, setWalletsInitialized] = useState(false);
  const [preferredFiatCurrency, _setPreferredFiatCurrency] = useState(FiatUnit.USD);
  const [language, _setLanguage] = useState();
  const getPreferredCurrencyAsyncStorage = useAsyncStorage(currency.PREFERRED_CURRENCY).getItem;
  const getLanguageAsyncStorage = useAsyncStorage(LOC_STORAGE_KEY).getItem;
  const [isHandOffUseEnabled, setIsHandOffUseEnabled] = useState(false);
  const [ldsDEV, setLdsDEV] = useState(false);
  const [isPosMode, setIsPosMode] = useState(false);
  const [isDfxPos, setIsDfxPos] = useState(false);
  const [isDfxSwap, setIsDfxSwap] = useState(false);
  const [isElectrumDisabled, setIsElectrumDisabled] = useState(true);
  // Fail-safe until the boot effect below loads the real persisted value: Privacy.tsx mirrors
  // this into a module-level ref read by every sensitive screen, so starting `false` would
  // leave those screens briefly unprotected on cold start even for a user who opted in.
  const [isPrivacyBlurEnabled, setIsPrivacyBlurEnabled] = useState(true);
  const [lastSuccessfulBalanceRefresh, setLastSuccessfulBalanceRefresh] = useState(Date.now());
  const balanceRefreshInterval = useRef(null);
  const [cameraPermissionLastAskedTime, setCameraPermissionLastAskedTime] = useState(0);
  const [hideBalance, setHideBalance] = useState(false);

  useEffect(() => {
    BlueElectrum.isDisabled().then(setIsElectrumDisabled);
  }, []);

  const setIsHandOffUseEnabledAsyncStorage = value => {
    setIsHandOffUseEnabled(value);
    return BlueApp.setIsHandoffEnabled(value);
  };

  const setLdsDEVAsyncStorage = value => {
    setLdsDEV(value);
    return BlueApp.setIsLdsDevEnabled(value);
  };

  const setIsPosModeAsyncStorage = value => {
    setIsPosMode(value);
    return BlueApp.setIsPOSmodeEnabled(value);
  };

  const setIsDfxPosAsyncStorage = value => {
    setIsDfxPos(value);
    return BlueApp.setIsDfxPOSEnabled(value);
  };

  const setIsPrivacyBlurEnabledAsyncStorage = async value => {
    setIsPrivacyBlurEnabled(value);
    try {
      await BlueApp.setIsPrivacyBlurEnabled(value);
    } catch (e) {
      // revert instead of leaving the UI claiming a state that won't survive a restart -
      // the switch visibly snapping back is the failure signal
      setIsPrivacyBlurEnabled(!value);
      throw e;
    }
  };

  const setIsDfxSwapAsyncStorage = value => {
    setIsDfxSwap(value);
    return BlueApp.setIsDfxSwapEnabled(value);
  };

  const saveToDisk = useCallback(
    async (force = false) => {
      if (BlueApp.getWallets().length === 0 && !force) {
        return true;
      }
      BlueApp.tx_metadata = txMetadata;
      const saved = await BlueApp.saveToDisk();
      setWallets([...BlueApp.getWallets()]);
      txMetadata = BlueApp.tx_metadata;
      return saved;
    },
    [txMetadata],
  );

  const setCameraPermissionLastAskedTimeAsyncStorage = value => {
    setCameraPermissionLastAskedTime(value);
    return BlueApp.setCameraPermissionLastAskedTime(value);
  };

  useEffect(() => {
    setWallets(BlueApp.getWallets());
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const enabledHandoff = await BlueApp.isHandoffEnabled();
        setIsHandOffUseEnabled(!!enabledHandoff);
        const enabledLdsDev = await BlueApp.isLdsDevEnabled();
        setLdsDEV(!!enabledLdsDev);
        const enabledPosMode = await BlueApp.isPOSmodeEnabled();
        setIsPosMode(!!enabledPosMode);
        const enabledDfxPos = await BlueApp.isDfxPOSEnabled();
        setIsDfxPos(!!enabledDfxPos);
        const enabledDfxSwap = await BlueApp.isDfxSwapEnabled();
        setIsDfxSwap(!!enabledDfxSwap);
        const cameraPermissionLastAskedTime = await BlueApp.getCameraPermissionLastAskedTime();
        setCameraPermissionLastAskedTime(cameraPermissionLastAskedTime);
        const isHideBalance = await BlueApp.isHideBalanceEnabled();
        setHideBalance(!!isHideBalance);
        const enabledPrivacyBlur = await BlueApp.isPrivacyBlurEnabled();
        setIsPrivacyBlurEnabled(!!enabledPrivacyBlur);
      } catch (_e) {
        setIsHandOffUseEnabledAsyncStorage(false);
        setIsHandOffUseEnabled(false);
        setLdsDEVAsyncStorage(false);
        setLdsDEV(false);
        setIsPosModeAsyncStorage(false);
        setIsPosMode(false);
        setIsDfxPosAsyncStorage(false);
        setIsDfxPos(false);
        setIsDfxSwapAsyncStorage(false);
        setIsDfxSwap(false);
        // Fail-safe in-memory only, not persisted: unlike the flags above, "off" isn't the
        // safe direction for screen-capture protection, and an unrelated read failure
        // shouldn't overwrite a user's real (unread) persisted preference.
        setIsPrivacyBlurEnabled(true);
      }
    })();
  }, []);

  const getPreferredCurrency = async () => {
    const item = await getPreferredCurrencyAsyncStorage();
    _setPreferredFiatCurrency(item);
  };

  const setPreferredFiatCurrency = () => {
    getPreferredCurrency();
  };

  const getLanguage = async () => {
    const item = await getLanguageAsyncStorage();
    _setLanguage(item);
  };

  const setLanguage = () => {
    getLanguage();
  };

  useEffect(() => {
    getPreferredCurrency();
    getLanguageAsyncStorage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const resetWallets = () => {
    setWallets(BlueApp.getWallets());
  };

  const setWalletsWithNewOrder = wlts => {
    BlueApp.wallets = wlts;
    saveToDisk();
  };

  // A refresh that is asked for while one runs joins the running one instead of starting a
  // second chain on the same wallet objects.
  const refreshAllInFlight = useRef(null);
  const refreshAllWalletTransactions = () => {
    if (refreshAllInFlight.current) return refreshAllInFlight.current;
    const run = runRefreshAllWalletTransactions().finally(() => {
      refreshAllInFlight.current = null;
    });
    refreshAllInFlight.current = run;
    return run;
  };

  const runRefreshAllWalletTransactions = async () => {
    if (!BlueApp.wallets.length) return;

    // Each wallet is refreshed on its own: one failing wallet (e.g. an unreachable LNDhub
    // server) must not keep the others from being saved and shown. The refresh counts as
    // successful, and is saved and stamped in lastSuccessfulBalanceRefresh, when at least one
    // wallet refreshed. The stamp has two readers: revalidateBalancesInterval restarts the loop
    // when it is older than 40 s (restarting cannot repair a wallet whose server is gone), and
    // the Electrum settings show it as "Last Connection". When every wallet fails, nothing is
    // saved or stamped, as before. For a wallet that fails, the transaction caches its
    // fetchBalance dropped and that are still missing or empty are put back with their old balances,
    // so the save does not persist new balances next to an emptied cache; they are marked and
    // refetched on the next refresh (see snapshotWalletRefreshState).
    let anySucceeded = false;
    try {
      setWalletTransactionUpdateStatus(WalletTransactionsStatus.ALL);

      await BlueElectrum.waitTillConnected();
      await fetchSenderPaymentCodes();

      const results = await Promise.allSettled(
        BlueApp.wallets.map(wallet =>
          runWalletExclusive(wallet, async () => {
            const refresh = snapshotWalletRefreshState(wallet);
            try {
              await wallet.fetchBalance();
              await wallet.fetchTransactions();
              if (wallet.fetchPendingTransactions) {
                await wallet.fetchPendingTransactions();
              }
              if (wallet.fetchUserInvoices) {
                await wallet.fetchUserInvoices();
              }
            } catch (err) {
              refresh.restore();
              throw err;
            }
            refresh.done();
          }),
        ),
      );
      results.forEach((result, index) => {
        if (result.status === 'rejected') {
          console.warn(`refreshAllWalletTransactions: wallet index ${index} failed, retrying on next interval`, result.reason);
        }
      });
      anySucceeded = results.some(result => result.status === 'fulfilled');
      if (anySucceeded) setLastSuccessfulBalanceRefresh(Date.now());
    } catch (err) {
      anySucceeded = false;
      console.warn('refreshAllWalletTransactions: failed, retrying on next interval', err);
    } finally {
      setWalletTransactionUpdateStatus(WalletTransactionsStatus.NONE);
    }
    if (anySucceeded) await saveToDisk(); // caching
  };

  const fetchAndSaveWalletTransactions = async walletID => {
    const index = wallets.findIndex(wallet => wallet.getID() === walletID);
    let noErr = true;
    try {
      // 5sec debounce:
      setWalletTransactionUpdateStatus(walletID);
      if (+new Date() - _lastTimeTriedToRefetchWallet[walletID] < 5000) {
        return;
      }
      _lastTimeTriedToRefetchWallet[walletID] = +new Date();

      await BlueElectrum.waitTillConnected();
      const target = BlueApp.wallets[index];
      // The fetch helpers take an index. The lock can wait for a whole refresh chain, during
      // which the wallets can be reordered or deleted, so the index of the locked wallet is
      // resolved again right before each call (each helper reads BlueApp.wallets[index] before
      // its first await) and the chain fetches the same wallet it snapshotted.
      const indexOfTarget = () => {
        if (!target) return index;
        const current = BlueApp.wallets.indexOf(target);
        if (current === -1) throw new Error('wallet was removed during the refresh');
        return current;
      };
      const chain = async () => {
        if (target && !BlueApp.wallets.includes(target)) return; // removed while waiting for the lock
        const refresh = target ? snapshotWalletRefreshState(target) : null;
        try {
          await fetchWalletBalances(indexOfTarget());
          await fetchWalletTransactions(indexOfTarget());
        } catch (err) {
          // Not saved here, but a later save must not persist the caches fetchBalance dropped.
          if (refresh) refresh.restore();
          throw err;
        }
        if (refresh) refresh.done();
      };
      await (target ? runWalletExclusive(target, chain) : chain());
    } catch (err) {
      noErr = false;
      console.warn(`fetchAndSaveWalletTransactions: wallet index ${index} failed, retrying on next refresh`, err);
    } finally {
      setWalletTransactionUpdateStatus(WalletTransactionsStatus.NONE);
    }
    if (noErr) await saveToDisk(); // caching
  };

  const clearBalanceRefreshInterval = () => {
    if (balanceRefreshInterval.current) {
      clearInterval(balanceRefreshInterval.current);
      balanceRefreshInterval.current = null;
    }
  };

  const setBalanceRefreshInterval = () => {
    if (!wallets) return;
    clearBalanceRefreshInterval();
    refreshAllWalletTransactions().catch(err => console.error('setBalanceRefreshInterval: initial refresh rejected', err));
    balanceRefreshInterval.current = setInterval(() => {
      refreshAllWalletTransactions().catch(err => console.error('setBalanceRefreshInterval: scheduled refresh rejected', err));
    }, 20 * 1000);
  };

  const revalidateBalancesInterval = async () => {
    try {
      if (BlueApp.wallets.length === 0) return;

      const isElectrumDisabled = await BlueElectrum.isDisabled();
      if (isElectrumDisabled) return;

      const timeSinceLastRefresh = Date.now() - lastSuccessfulBalanceRefresh;
      if (timeSinceLastRefresh <= 40 * 1000) {
        return;
      }

      // isConnected is `boolean | null`; only a definite false means offline. Coercing
      // unknown to offline would gate connectMain() off for every caller.
      const netInfo = await fetchNetInfo();
      const isOffline = netInfo.isConnected === false;
      BlueElectrum.setNetworkConnected(!isOffline);
      if (isOffline) return;

      setBalanceRefreshInterval();
    } catch (err) {
      console.error('revalidateBalancesInterval: failed', err);
    }
  };

  const addWallet = wallet => {
    if (BlueApp.wallets.some(w => w.getID() === wallet.getID())) return;
    BlueApp.wallets.push(wallet);
    setWallets([...BlueApp.getWallets()]);
  };

  const deleteWallet = wallet => {
    BlueApp.deleteWallet(wallet);
    setWallets([...BlueApp.getWallets()]);
  };

  const addAndSaveWallet = async w => {
    if (wallets.some(i => i.getID() === w.getID())) {
      ReactNativeHapticFeedback.trigger('notificationError', { ignoreAndroidSystemSettings: false });
      Alert.alert('', 'This wallet has been previously imported.');
      return;
    }
    ReactNativeHapticFeedback.trigger('notificationSuccess', { ignoreAndroidSystemSettings: false });
    w.setUserHasSavedExport(true);
    w.setUserHasBackedUpSeed(true);
    addWallet(w);
    let saved;
    try {
      saved = await saveToDisk();
    } catch (e) {
      deleteWallet(w);
      throw e;
    }
    await rollbackWalletIfSaveFailed(
      saved,
      () => deleteWallet(w),
      () => saveToDisk(true),
    );
    A(A.ENUM.CREATED_WALLET);
    majorTomToGroundControl(w.getAllExternalAddresses(), [], []);
    // Background (don't await) so import/add flows navigate immediately instead of freezing on a
    // slow/unreachable Electrum call; refresh the list again once the balance lands.
    w.fetchBalance()
      .then(() => setWallets([...BlueApp.getWallets()]))
      .catch(e => console.warn('addAndSaveWallet: fetchBalance failed', e));
    w.fetchTransactions().catch(() => console.warn('addAndSaveWallet: fetchTransactions failed'));
    setWallets([...BlueApp.getWallets()]);
  };

  const toggleHideBalance = () => {
    setHideBalance(prev => {
      const next = !prev;
      BlueApp.setIsHideBalanceEnabled(next);
      return next;
    });
  };

  let txMetadata = BlueApp.tx_metadata || {};
  const getTransactions = BlueApp.getTransactions;
  const isAdvancedModeEnabled = BlueApp.isAdvancedModeEnabled;

  const fetchSenderPaymentCodes = BlueApp.fetchSenderPaymentCodes;
  const fetchWalletBalances = BlueApp.fetchWalletBalances;
  const fetchWalletTransactions = BlueApp.fetchWalletTransactions;
  const getBalance = BlueApp.getBalance;
  const isStorageEncrypted = BlueApp.storageIsEncrypted;
  const startAndDecrypt = BlueApp.startAndDecrypt;
  const encryptStorage = BlueApp.encryptStorage;
  const sleep = BlueApp.sleep;
  const setHodlHodlApiKey = BlueApp.setHodlHodlApiKey;
  const getHodlHodlApiKey = BlueApp.getHodlHodlApiKey;
  const createFakeStorage = BlueApp.createFakeStorage;
  const decryptStorage = BlueApp.decryptStorage;
  const isPasswordInUse = BlueApp.isPasswordInUse;
  const cachedPassword = BlueApp.cachedPassword;
  const setIsAdvancedModeEnabled = BlueApp.setIsAdvancedModeEnabled;
  const getHodlHodlSignatureKey = BlueApp.getHodlHodlSignatureKey;
  const addHodlHodlContract = BlueApp.addHodlHodlContract;
  const getHodlHodlContracts = BlueApp.getHodlHodlContracts;
  const setDoNotTrack = BlueApp.setDoNotTrack;
  const isDoNotTrackEnabled = BlueApp.isDoNotTrackEnabled;
  const getItem = BlueApp.getItem;
  const setItem = BlueApp.setItem;

  return (
    <BlueStorageContext.Provider
      value={{
        wallets,
        setWalletsWithNewOrder,
        txMetadata,
        saveToDisk,
        getTransactions,
        selectedWallet,
        setSelectedWallet,
        addWallet,
        deleteWallet,
        addAndSaveWallet,
        setItem,
        getItem,
        getHodlHodlContracts,
        isAdvancedModeEnabled,
        fetchWalletBalances,
        fetchWalletTransactions,
        fetchAndSaveWalletTransactions,
        isStorageEncrypted,
        getHodlHodlSignatureKey,
        encryptStorage,
        startAndDecrypt,
        cachedPassword,
        addHodlHodlContract,
        getBalance,
        walletsInitialized,
        setWalletsInitialized,
        refreshAllWalletTransactions,
        sleep,
        setHodlHodlApiKey,
        createFakeStorage,
        resetWallets,
        getHodlHodlApiKey,
        decryptStorage,
        isPasswordInUse,
        setIsAdvancedModeEnabled,
        setPreferredFiatCurrency,
        preferredFiatCurrency,
        setLanguage,
        language,
        isHandOffUseEnabled,
        setIsHandOffUseEnabledAsyncStorage,
        walletTransactionUpdateStatus,
        setWalletTransactionUpdateStatus,
        setDoNotTrack,
        isDoNotTrackEnabled,
        isElectrumDisabled,
        setIsElectrumDisabled,
        isPrivacyBlurEnabled,
        setIsPrivacyBlurEnabledAsyncStorage,
        lastSuccessfulBalanceRefresh,
        setBalanceRefreshInterval,
        clearBalanceRefreshInterval,
        revalidateBalancesInterval,
        hideBalance,
        toggleHideBalance,
        // Feature flags
        ldsDEV,
        setLdsDEVAsyncStorage,
        isPosMode,
        setIsPosModeAsyncStorage,
        isDfxPos,
        setIsDfxPosAsyncStorage,
        isDfxSwap,
        setIsDfxSwapAsyncStorage,
        cameraPermissionLastAskedTime,
        setCameraPermissionLastAskedTimeAsyncStorage,
      }}
    >
      {children}
    </BlueStorageContext.Provider>
  );
};

BlueStorageProvider.propTypes = {
  children: PropTypes.node,
};
