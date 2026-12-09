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

// HD Electrum wallets drop the cached transactions of an address whose balance changed
// (AbstractHDElectrumWallet._fetchBalance) so that the following fetchTransactions refetches
// them. These are the caches and the balance maps they pair with.
const DROPPED_CACHES = [
  ['_txs_by_external_index', '_balances_by_external_index'],
  ['_txs_by_internal_index', '_balances_by_internal_index'],
];

const isObject = value => value !== null && typeof value === 'object';

const captureCaches = target => {
  if (!isObject(target)) return null;
  const captured = [];
  for (const [txsKey, balancesKey] of DROPPED_CACHES) {
    const txs = target[txsKey];
    // A single-address wallet keeps a flat array here and replaces it in one assignment.
    if (!isObject(txs) || Array.isArray(txs)) continue;
    const balances = isObject(target[balancesKey]) ? target[balancesKey] : {};
    const entries = [];
    for (const index of Object.keys(txs)) {
      if (!Array.isArray(txs[index])) continue;
      entries.push({ index, txs: txs[index].slice(), balance: balances[index] });
    }
    captured.push({ txsKey, balancesKey, entries });
  }
  return captured;
};

const refillCaches = (target, captured) => {
  if (!captured) return;
  for (const { txsKey, balancesKey, entries } of captured) {
    const txs = target[txsKey];
    if (!isObject(txs) || Array.isArray(txs)) continue;
    for (const { index, txs: cachedTxs, balance } of entries) {
      if (cachedTxs.length === 0) continue;
      // An index counts as dropped when it is missing or empty now: fetchTransactions sets every
      // index to `[]` before its first await, so a rejected fetch leaves the dropped entry as
      // `[]`. A non-empty entry was written after the snapshot and is never replaced.
      const current = txs[index];
      if (current !== undefined && !(Array.isArray(current) && current.length === 0)) continue;
      txs[index] = cachedTxs.slice();
      // The old balance goes back with its old transactions, so the next fetchBalance sees
      // the change again and drops and refetches this address.
      if (balance !== undefined && isObject(target[balancesKey])) target[balancesKey][index] = balance;
    }
  }
};

/**
 * Captures the transaction caches an HD wallet's fetchBalance may drop, and returns a function
 * that puts back the cache entries that are missing or empty, each with the balance entry it was
 * cached with. It never replaces a non-empty entry or any other field, so a refresh or a writer
 * that ran in between is kept. A watch-only wallet keeps these caches in its
 * _hdWalletInstance, which is covered as well.
 */
export const snapshotWalletRefreshState = wallet => {
  const own = captureCaches(wallet);
  const hdInstance = isObject(wallet._hdWalletInstance) ? wallet._hdWalletInstance : null;
  const nested = captureCaches(hdInstance);
  return () => {
    refillCaches(wallet, own);
    if (hdInstance && wallet._hdWalletInstance === hdInstance) refillCaches(hdInstance, nested);
  };
};
