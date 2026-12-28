import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { dfxConnectAtInit, dfxAvailabilityFromSettled, dfxForbiddenWalletIds } from '../../api/dfx/dfx-connect-at-init';
import { SparkWallet } from '../../class/wallets/spark-wallet';
import { MultisigHDWallet } from '../../class';

describe('dfxConnectAtInit', () => {
  it('keeps HD and LDS in the start-up connect list', () => {
    assert.strictEqual(dfxConnectAtInit('HDsegwitBech32'), true);
    assert.strictEqual(dfxConnectAtInit('lightningLdsWallet'), true);
  });

  it('skips Spark and multisig so a disconnected Spark SDK cannot hide Buy/Sell', () => {
    assert.strictEqual(dfxConnectAtInit(SparkWallet.type), false);
    assert.strictEqual(dfxConnectAtInit('HDmultisig'), false);
    assert.strictEqual(dfxConnectAtInit(MultisigHDWallet.type), false);

    const walletSrc = fs.readFileSync(path.resolve(__dirname, '../../class/wallets/multisig-hd-wallet.js'), 'utf8');
    const typeMatch = walletSrc.match(/^\s*static type = '([^']+)';/m);
    assert.strictEqual(typeMatch && typeMatch[1], 'HDmultisig');
  });
});

describe('dfxAvailabilityFromSettled', () => {
  it('is available when any wallet session succeeds', () => {
    const results = [
      { status: 'fulfilled', value: 'tok' },
      { status: 'rejected', reason: new Error('Spark SDK is not connected') },
    ];
    assert.strictEqual(dfxAvailabilityFromSettled(results), 'available');
  });

  it('is forbidden only when every wallet is 403', () => {
    const results = [
      { status: 'rejected', reason: { statusCode: 403 } },
      { status: 'rejected', reason: { statusCode: 403 } },
    ];
    assert.strictEqual(dfxAvailabilityFromSettled(results), 'forbidden');
  });

  it("returns 'throw' when nothing succeeded and the failure is not 403", () => {
    const results = [{ status: 'rejected', reason: new Error('network') }];
    assert.strictEqual(dfxAvailabilityFromSettled(results), 'throw');
  });
});

describe('dfxForbiddenWalletIds', () => {
  it('lists only the wallets DFX refused with 403', () => {
    const results = [
      { status: 'fulfilled', value: 'tok' },
      { status: 'rejected', reason: { statusCode: 403 } },
      { status: 'rejected', reason: new Error('network') },
    ];
    assert.deepStrictEqual(dfxForbiddenWalletIds(['ok', 'refused', 'offline'], results), ['refused']);
  });
});
