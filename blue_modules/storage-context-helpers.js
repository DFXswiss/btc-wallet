export const rollbackWalletIfSaveFailed = async (saved, removeWallet, persist) => {
  if (saved) return;

  removeWallet();
  let persisted = false;
  try {
    persisted = await persist();
  } catch (_e) {
    persisted = false;
  }

  if (persisted) {
    throw new Error('Failed to save wallet to storage. The wallet was not added.');
  }
  throw new Error('Failed to save wallet to storage.');
};

// Fields that fetchBalance / fetchTransactions / fetchPendingTransactions / fetchUserInvoices
// write. Balances and transaction caches belong together: HD wallets drop the cached
// transactions of an address whose balance changed so that fetchTransactions refetches them.
const REFRESH_STATE_KEYS = [
  'balance',
  'unconfirmed_balance',
  'balance_raw',
  'utxo',
  '_utxo',
  '_lastBalanceFetch',
  '_lastTxFetch',
  'next_free_address_index',
  'next_free_change_address_index',
  '_next_free_payment_code_address_index',
  '_balances_by_external_index',
  '_balances_by_internal_index',
  '_balances_by_payment_code_index',
  '_txs_by_external_index',
  '_txs_by_internal_index',
  '_txs_by_payment_code_index',
  'transactions_raw',
  'pending_transactions_raw',
  'user_invoices_raw',
];

const isPlainContainer = value => {
  if (Array.isArray(value)) return true;
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const cloneState = value => {
  if (Array.isArray(value)) return value.map(cloneState);
  if (isPlainContainer(value)) {
    const copy = {};
    for (const key of Object.keys(value)) copy[key] = cloneState(value[key]);
    return copy;
  }
  return value;
};

const captureFields = target => {
  const fields = [];
  for (const key of REFRESH_STATE_KEYS) {
    const present = Object.prototype.hasOwnProperty.call(target, key);
    fields.push({ key, present, value: present ? cloneState(target[key]) : undefined });
  }
  return fields;
};

const restoreFields = (target, fields) => {
  for (const { key, present, value } of fields) {
    if (present) {
      target[key] = cloneState(value);
    } else {
      delete target[key];
    }
  }
};

/**
 * Captures the refresh state of a wallet (balances, address indexes and transaction caches) and
 * returns a function that puts it back. A watch-only wallet keeps that state in its
 * _hdWalletInstance, which is captured and restored as well.
 */
export const snapshotWalletRefreshState = wallet => {
  const own = captureFields(wallet);
  const hadHdInstance = Object.prototype.hasOwnProperty.call(wallet, '_hdWalletInstance');
  const hdInstance = hadHdInstance ? wallet._hdWalletInstance : undefined;
  const nested = hdInstance && typeof hdInstance === 'object' ? captureFields(hdInstance) : null;
  return () => {
    restoreFields(wallet, own);
    if (hadHdInstance) {
      wallet._hdWalletInstance = hdInstance;
      if (nested) restoreFields(hdInstance, nested);
    } else {
      delete wallet._hdWalletInstance;
    }
  };
};
