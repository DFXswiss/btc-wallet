// The wallet classes are not imported: loading them from here first trips their circular imports. The
// values equal the static `type` of the wallet classes (a test pins it).

/** Lightning wallet types that can be the user's Lightning wallet, in order of preference. */
export const LIGHTNING_WALLET_TYPES = ['lightningCustodianWallet', 'sparkWallet'];

/**
 * lightning.space (LDS) wallet types. The service was discontinued: these wallets are never chosen as the
 * Lightning wallet or as the target of receive, scan or buy/sell, and they can only be deleted.
 */
export const RETIRED_LDS_WALLET_TYPES = ['lightningLdsWallet', 'taprootLdsWallet'];

export function isRetiredLdsWallet(wallet?: { type: string } | null): boolean {
  return Boolean(wallet) && RETIRED_LDS_WALLET_TYPES.includes((wallet as { type: string }).type);
}

/**
 * The user's Lightning wallet: a custom LNDHub one or a Spark one. A user has one of them; should both exist,
 * LNDHub wins. lightning.space wallets and Taproot asset wallets are off-chain too but are never the Lightning
 * wallet.
 */
export function getLightningWallet<T extends { type: string }>(wallets: T[]): T | undefined {
  for (const type of LIGHTNING_WALLET_TYPES) {
    const wallet = wallets.find(w => w.type === type);
    if (wallet) return wallet;
  }
  return undefined;
}

/** LNDHub wallets pay lightning.space and DFX Lightning addresses without the domain fee. */
export function walletWaivesDomainFees(wallet: { type: string }): boolean {
  return wallet.type === 'lightningCustodianWallet';
}
