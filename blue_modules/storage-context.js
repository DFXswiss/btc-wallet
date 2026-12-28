import React, { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Alert } from 'react-native';
import ReactNativeHapticFeedback from 'react-native-haptic-feedback';
import AsyncStorage from '@react-native-async-storage/async-storage';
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

// Plain module functions (same calls `useAsyncStorage(key).getItem` made) so the callbacks below can
// keep a stable identity: `useAsyncStorage` returns new functions on every render.
const getPreferredCurrencyAsyncStorage = () => AsyncStorage.getItem(currency.PREFERRED_CURRENCY);
const getLanguageAsyncStorage = () => AsyncStorage.getItem(LOC_STORAGE_KEY);

export const WalletTransactionsStatus = { NONE: false, ALL: true };
export const BlueStorageContext = createContext();

// Every function on the context keeps its identity across provider re-renders (useCallback), and
// the context value itself only changes when one of its state fields changes (useMemo). Consumers
// list these functions as effect dependencies - e.g. the confirmation poll on Transaction Status
// and the balance poll on Receive - so a new identity on every balance refresh (every 20s) would
// tear their intervals down before they fire. The functions read wallets and other fast-changing
// values from BlueApp or refs at call time, so a stable identity never means stale data.
export const BlueStorageProvider = ({ children }) => {
  const [wallets, setWallets] = useState([]);
  const [selectedWallet, setSelectedWallet] = useState('');
  const [walletTransactionUpdateStatus, setWalletTransactionUpdateStatus] = useState(WalletTransactionsStatus.NONE);
  const [walletsInitialized, setWalletsInitialized] = useState(false);
  const [preferredFiatCurrency, _setPreferredFiatCurrency] = useState(FiatUnit.USD);
  const [language, _setLanguage] = useState();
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
  const [lastSuccessfulBalanceRefresh, _setLastSuccessfulBalanceRefresh] = useState(Date.now);
  // Mirror of lastSuccessfulBalanceRefresh for revalidateBalancesInterval, so that callback does
  // not need the state as a dependency (it changes on every successful 20s refresh).
  const lastSuccessfulBalanceRefreshRef = useRef(lastSuccessfulBalanceRefresh);
  const balanceRefreshInterval = useRef(null);
  const [cameraPermissionLastAskedTime, setCameraPermissionLastAskedTime] = useState(0);
  const [hideBalance, setHideBalance] = useState(false);

  // The object BlueApp persists: consumers mutate it (memos) and then call saveToDisk. The fallback
  // keeps one identity, so a missing BlueApp.tx_metadata neither changes the value on every render
  // nor loses what consumers wrote into it (saveToDisk hands it to BlueApp).
  const [fallbackTxMetadata] = useState(() => ({}));
  const txMetadata = BlueApp.tx_metadata || fallbackTxMetadata;

  useEffect(() => {
    BlueElectrum.isDisabled().then(setIsElectrumDisabled);
  }, []);

  const setLastSuccessfulBalanceRefresh = useCallback(value => {
    lastSuccessfulBalanceRefreshRef.current = value;
    _setLastSuccessfulBalanceRefresh(value);
  }, []);

  const setIsHandOffUseEnabledAsyncStorage = useCallback(value => {
    setIsHandOffUseEnabled(value);
    return BlueApp.setIsHandoffEnabled(value);
  }, []);

  const setLdsDEVAsyncStorage = useCallback(value => {
    setLdsDEV(value);
    return BlueApp.setIsLdsDevEnabled(value);
  }, []);

  const setIsPosModeAsyncStorage = useCallback(value => {
    setIsPosMode(value);
    return BlueApp.setIsPOSmodeEnabled(value);
  }, []);

  const setIsDfxPosAsyncStorage = useCallback(value => {
    setIsDfxPos(value);
    return BlueApp.setIsDfxPOSEnabled(value);
  }, []);

  const setIsPrivacyBlurEnabledAsyncStorage = useCallback(async value => {
    setIsPrivacyBlurEnabled(value);
    try {
      await BlueApp.setIsPrivacyBlurEnabled(value);
    } catch (e) {
      // revert instead of leaving the UI claiming a state that won't survive a restart -
      // the switch visibly snapping back is the failure signal
      setIsPrivacyBlurEnabled(!value);
      throw e;
    }
  }, []);

  const setIsDfxSwapAsyncStorage = useCallback(value => {
    setIsDfxSwap(value);
    return BlueApp.setIsDfxSwapEnabled(value);
  }, []);

  const saveToDisk = useCallback(
    async (force = false) => {
      if (BlueApp.getWallets().length === 0 && !force) {
        return true;
      }
      if (!BlueApp.tx_metadata) BlueApp.tx_metadata = fallbackTxMetadata;
      const saved = await BlueApp.saveToDisk();
      setWallets([...BlueApp.getWallets()]);
      return saved;
    },
    [fallbackTxMetadata],
  );

  const setCameraPermissionLastAskedTimeAsyncStorage = useCallback(value => {
    setCameraPermissionLastAskedTime(value);
    return BlueApp.setCameraPermissionLastAskedTime(value);
  }, []);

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const getPreferredCurrency = useCallback(async () => {
    const item = await getPreferredCurrencyAsyncStorage();
    _setPreferredFiatCurrency(item);
  }, []);

  const setPreferredFiatCurrency = useCallback(() => {
    getPreferredCurrency();
  }, [getPreferredCurrency]);

  const getLanguage = useCallback(async () => {
    const item = await getLanguageAsyncStorage();
    _setLanguage(item);
  }, []);

  const setLanguage = useCallback(() => {
    getLanguage();
  }, [getLanguage]);

  useEffect(() => {
    getPreferredCurrency();
    getLanguageAsyncStorage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const resetWallets = useCallback(() => {
    setWallets(BlueApp.getWallets());
  }, []);

  const setWalletsWithNewOrder = useCallback(
    wlts => {
      BlueApp.wallets = wlts;
      saveToDisk();
    },
    [saveToDisk],
  );

  // A refresh that is asked for while one runs joins the running one instead of starting a
  // second chain on the same wallet objects.
  const refreshAllInFlight = useRef(null);

  const runRefreshAllWalletTransactions = useCallback(async () => {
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
      await BlueApp.fetchSenderPaymentCodes();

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
  }, [saveToDisk, setLastSuccessfulBalanceRefresh]);

  const refreshAllWalletTransactions = useCallback(() => {
    if (refreshAllInFlight.current) return refreshAllInFlight.current;
    const run = runRefreshAllWalletTransactions().finally(() => {
      refreshAllInFlight.current = null;
    });
    refreshAllInFlight.current = run;
    return run;
  }, [runRefreshAllWalletTransactions]);

  const fetchAndSaveWalletTransactions = useCallback(
    async walletID => {
      // BlueApp's list, not the `wallets` state: the index goes into BlueApp.fetchWallet*(index),
      // and reading it at call time keeps this callback independent of the wallets array identity.
      const index = BlueApp.getWallets().findIndex(wallet => wallet.getID() === walletID);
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
            await BlueApp.fetchWalletBalances(indexOfTarget());
            await BlueApp.fetchWalletTransactions(indexOfTarget());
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
    },
    [saveToDisk],
  );

  const clearBalanceRefreshInterval = useCallback(() => {
    if (balanceRefreshInterval.current) {
      clearInterval(balanceRefreshInterval.current);
      balanceRefreshInterval.current = null;
    }
  }, []);

  const setBalanceRefreshInterval = useCallback(() => {
    if (!BlueApp.getWallets()) return;
    clearBalanceRefreshInterval();
    refreshAllWalletTransactions().catch(err => console.error('setBalanceRefreshInterval: initial refresh rejected', err));
    balanceRefreshInterval.current = setInterval(() => {
      refreshAllWalletTransactions().catch(err => console.error('setBalanceRefreshInterval: scheduled refresh rejected', err));
    }, 20 * 1000);
  }, [clearBalanceRefreshInterval, refreshAllWalletTransactions]);

  const revalidateBalancesInterval = useCallback(async () => {
    try {
      if (BlueApp.wallets.length === 0) return;

      const isElectrumDisabled = await BlueElectrum.isDisabled();
      if (isElectrumDisabled) return;

      const timeSinceLastRefresh = Date.now() - lastSuccessfulBalanceRefreshRef.current;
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
  }, [setBalanceRefreshInterval]);

  const addWallet = useCallback(wallet => {
    if (BlueApp.wallets.some(w => w.getID() === wallet.getID())) return;
    BlueApp.wallets.push(wallet);
    setWallets([...BlueApp.getWallets()]);
  }, []);

  const deleteWallet = useCallback(wallet => {
    BlueApp.deleteWallet(wallet);
    setWallets([...BlueApp.getWallets()]);
  }, []);

  const addAndSaveWallet = useCallback(
    async w => {
      if (BlueApp.getWallets().some(i => i.getID() === w.getID())) {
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
    },
    [addWallet, deleteWallet, saveToDisk],
  );

  const toggleHideBalance = useCallback(() => {
    setHideBalance(prev => {
      const next = !prev;
      BlueApp.setIsHideBalanceEnabled(next);
      return next;
    });
  }, []);

  // BlueApp methods are arrow class fields of one singleton, so these identities are stable.
  const getTransactions = BlueApp.getTransactions;
  const isAdvancedModeEnabled = BlueApp.isAdvancedModeEnabled;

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

  const value = useMemo(
    () => ({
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
    }),
    [
      wallets,
      setWalletsWithNewOrder,
      txMetadata,
      saveToDisk,
      getTransactions,
      selectedWallet,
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
      setDoNotTrack,
      isDoNotTrackEnabled,
      isElectrumDisabled,
      isPrivacyBlurEnabled,
      setIsPrivacyBlurEnabledAsyncStorage,
      lastSuccessfulBalanceRefresh,
      setBalanceRefreshInterval,
      clearBalanceRefreshInterval,
      revalidateBalancesInterval,
      hideBalance,
      toggleHideBalance,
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
    ],
  );

  return <BlueStorageContext.Provider value={value}>{children}</BlueStorageContext.Provider>;
};

BlueStorageProvider.propTypes = {
  children: PropTypes.node,
};
