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

// Returns the refilled indexes per cache, e.g. { _txs_by_external_index: ['0'] }.
const refillCaches = (target, captured) => {
  const refilled = {};
  if (!captured) return refilled;
  for (const { txsKey, balancesKey, entries } of captured) {
    const txs = target[txsKey];
    if (!isObject(txs) || Array.isArray(txs)) continue;
    for (const { index, txs: cachedTxs, balance } of entries) {
      if (cachedTxs.length === 0) continue;
      // An index counts as dropped when it is missing or empty now: fetchTransactions sets a
      // missing index to `[]` before its first await, so a rejected fetch leaves the dropped
      // entry as `[]`. A non-empty entry was written after the snapshot and is never replaced.
      const current = txs[index];
      if (current !== undefined && !(Array.isArray(current) && current.length === 0)) continue;
      txs[index] = cachedTxs.slice();
      // The old balance goes back with its old transactions, so a save stays paired.
      if (balance !== undefined && isObject(target[balancesKey])) target[balancesKey][index] = balance;
      (refilled[txsKey] = refilled[txsKey] || []).push(index);
    }
  }
  return refilled;
};

// A refilled index must be refetched even when the chain balance later equals the old balance
// again, which fetchBalance alone would not notice. The refilled indexes are therefore marked on
// the wallet (a plain field, so the mark is saved and loaded with it) and dropped again at the
// start of the next refresh. An index leaves the mark only when a refresh that dropped it
// itself succeeded, i.e. refetched it; refreshes of the same wallet may overlap.
const MARK_OWN = '_refetchTxIndexes';
const MARK_HD = '_refetchHdTxIndexes';

// Drops the marked entries that are present and returns those indexes per cache.
const dropMarked = (target, marks) => {
  const dropped = {};
  if (!isObject(target) || !isObject(marks)) return dropped;
  for (const txsKey of Object.keys(marks)) {
    const txs = target[txsKey];
    if (!isObject(txs) || Array.isArray(txs) || !Array.isArray(marks[txsKey])) continue;
    for (const index of marks[txsKey]) {
      if (!Object.prototype.hasOwnProperty.call(txs, index)) continue;
      delete txs[index];
      (dropped[txsKey] = dropped[txsKey] || []).push(index);
    }
  }
  return dropped;
};

const writeMark = (wallet, key, mark) => {
  const kept = {};
  for (const txsKey of Object.keys(mark)) if (mark[txsKey].length > 0) kept[txsKey] = mark[txsKey];
  if (Object.keys(kept).length > 0) {
    wallet[key] = kept;
  } else {
    delete wallet[key];
  }
};

// Adds indexes to the mark; never removes any.
const addToMark = (wallet, key, indexes) => {
  const mark = isObject(wallet[key]) ? { ...wallet[key] } : {};
  for (const txsKey of Object.keys(indexes)) {
    const current = Array.isArray(mark[txsKey]) ? mark[txsKey] : [];
    mark[txsKey] = [...current, ...indexes[txsKey].filter(index => !current.includes(index))];
  }
  writeMark(wallet, key, mark);
};

// Of the indexes this call dropped, those whose entry was really refetched. fetchTransactions
// replaces every transaction of a requested address with a new object, while a refill by an
// overlapping refresh puts the captured objects back; an entry that still holds one of the
// captured objects was not refetched.
const refetchedIndexes = (target, captured, dropped) => {
  const refetched = {};
  if (!isObject(target) || !captured) return refetched;
  for (const { txsKey, entries } of captured) {
    if (!Array.isArray(dropped[txsKey])) continue;
    const txs = target[txsKey];
    if (!isObject(txs) || Array.isArray(txs)) continue;
    for (const index of dropped[txsKey]) {
      const current = txs[index];
      if (!Array.isArray(current)) continue;
      const entry = entries.find(e => e.index === index);
      if (entry && current.some(tx => entry.txs.includes(tx))) continue;
      (refetched[txsKey] = refetched[txsKey] || []).push(index);
    }
  }
  return refetched;
};

// Removes only the given indexes from the mark.
const removeFromMark = (wallet, key, indexes) => {
  if (!isObject(wallet[key])) return;
  const mark = { ...wallet[key] };
  for (const txsKey of Object.keys(indexes)) {
    if (!Array.isArray(mark[txsKey])) continue;
    mark[txsKey] = mark[txsKey].filter(index => !indexes[txsKey].includes(index));
  }
  writeMark(wallet, key, mark);
};

/**
 * Starts the refresh of one wallet. It captures the transaction caches an HD wallet's
 * fetchBalance may drop, then drops the entries marked by an earlier failed refresh so that
 * fetchTransactions refetches them. A watch-only wallet keeps these caches in its
 * _hdWalletInstance, which is covered as well.
 *
 * restore(): call when the refresh failed. Puts back the cache entries that are missing or
 * empty, each with the balance entry it was cached with, and adds them to the mark. It never
 * replaces a non-empty entry or any other field, and never removes an index from the mark.
 * done(): call when the refresh succeeded. Removes from the mark only the indexes this call
 * dropped and whose entry was refetched since; an overlapping refresh may have refilled one.
 */
export const snapshotWalletRefreshState = wallet => {
  const own = captureCaches(wallet);
  const hdInstance = isObject(wallet._hdWalletInstance) ? wallet._hdWalletInstance : null;
  const nested = captureCaches(hdInstance);
  const droppedOwn = dropMarked(wallet, wallet[MARK_OWN]);
  const droppedHd = hdInstance ? dropMarked(hdInstance, wallet[MARK_HD]) : {};
  return {
    restore: () => {
      addToMark(wallet, MARK_OWN, refillCaches(wallet, own));
      if (hdInstance && wallet._hdWalletInstance === hdInstance) addToMark(wallet, MARK_HD, refillCaches(hdInstance, nested));
    },
    done: () => {
      removeFromMark(wallet, MARK_OWN, refetchedIndexes(wallet, own, droppedOwn));
      if (hdInstance && wallet._hdWalletInstance === hdInstance) {
        removeFromMark(wallet, MARK_HD, refetchedIndexes(hdInstance, nested, droppedHd));
      }
    },
  };
};
