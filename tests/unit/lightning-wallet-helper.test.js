import assert from 'assert';
import {
  getLightningWallet,
  isRetiredLdsWallet,
  LIGHTNING_WALLET_TYPES,
  RETIRED_LDS_WALLET_TYPES,
  walletWaivesDomainFees,
} from '../../helpers/lightning-wallet';
import { LightningCustodianWallet } from '../../class';
import { LightningLdsWallet } from '../../class/wallets/lightning-lds-wallet';
import { TaprootLdsWallet } from '../../class/wallets/taproot-lds-wallet';
import { SparkWallet } from '../../class/wallets/spark-wallet';

const wallet = (type, id = type) => ({ type, chain: type === 'HDsegwitBech32' ? 'ONCHAIN' : 'OFFCHAIN', id });

describe('getLightningWallet', () => {
  it('names the wallet classes by their exact types, custom LNDHub first', () => {
    assert.deepStrictEqual(LIGHTNING_WALLET_TYPES, [LightningCustodianWallet.type, SparkWallet.type]);
    assert.deepStrictEqual(RETIRED_LDS_WALLET_TYPES, [LightningLdsWallet.type, TaprootLdsWallet.type]);
  });

  it('returns the custom LNDHub or Spark wallet', () => {
    for (const type of ['lightningCustodianWallet', 'sparkWallet']) {
      assert.strictEqual(getLightningWallet([wallet('HDsegwitBech32'), wallet(type)]).type, type);
    }
  });

  it('chooses Spark over a lightning.space wallet, whatever their order', () => {
    assert.strictEqual(getLightningWallet([wallet('lightningLdsWallet'), wallet('sparkWallet')]).type, 'sparkWallet');
    assert.strictEqual(getLightningWallet([wallet('sparkWallet'), wallet('lightningLdsWallet')]).type, 'sparkWallet');
  });

  it('never returns a lightning.space wallet, so the main wallet is used when it is the only one', () => {
    assert.strictEqual(getLightningWallet([wallet('HDsegwitBech32'), wallet('lightningLdsWallet')]), undefined);
  });

  it('never returns a Taproot asset wallet', () => {
    assert.strictEqual(getLightningWallet([wallet('HDsegwitBech32'), wallet('taprootLdsWallet')]), undefined);
    assert.strictEqual(getLightningWallet([wallet('taprootLdsWallet'), wallet('sparkWallet')]).type, 'sparkWallet');
  });

  it('keeps a custom LNDHub wallet ahead of Spark', () => {
    assert.strictEqual(getLightningWallet([wallet('sparkWallet'), wallet('lightningCustodianWallet')]).type, 'lightningCustodianWallet');
    assert.strictEqual(
      getLightningWallet([wallet('lightningLdsWallet'), wallet('sparkWallet'), wallet('lightningCustodianWallet')]).type,
      'lightningCustodianWallet',
    );
  });

  it('returns undefined without a Lightning wallet', () => {
    assert.strictEqual(getLightningWallet([wallet('HDsegwitBech32')]), undefined);
    assert.strictEqual(getLightningWallet([]), undefined);
  });
});

describe('isRetiredLdsWallet', () => {
  it('is true for lightning.space wallets only', () => {
    assert.strictEqual(isRetiredLdsWallet({ type: LightningLdsWallet.type }), true);
    assert.strictEqual(isRetiredLdsWallet({ type: TaprootLdsWallet.type }), true);
    assert.strictEqual(isRetiredLdsWallet({ type: LightningCustodianWallet.type }), false);
    assert.strictEqual(isRetiredLdsWallet({ type: SparkWallet.type }), false);
    assert.strictEqual(isRetiredLdsWallet(undefined), false);
    assert.strictEqual(isRetiredLdsWallet(null), false);
  });
});

describe('walletWaivesDomainFees', () => {
  it('waives the domain fee for custom LNDHub wallets only', () => {
    assert.strictEqual(walletWaivesDomainFees({ type: LightningCustodianWallet.type }), true);
    assert.strictEqual(walletWaivesDomainFees({ type: LightningLdsWallet.type }), false);
    assert.strictEqual(walletWaivesDomainFees({ type: SparkWallet.type }), false);
    assert.strictEqual(walletWaivesDomainFees({ type: 'taprootLdsWallet' }), false);
  });
});
