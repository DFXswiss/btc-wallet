import assert from 'assert';
import Config from 'react-native-config';
import { configuredLnurlDomain, isOnConfiguredLnurlDomain, lightningAddressName } from '../../api/spark/lightning-address-domain';
import { SPARK_ADDRESS_TRUSTED_DOMAINS, trustsSparkAddress } from '../../helpers/freeLightningDomains';

afterEach(() => {
  delete Config.BREEZ_LNURL_DOMAIN;
});

describe('configuredLnurlDomain', () => {
  it('is undefined when BREEZ_LNURL_DOMAIN is missing or blank', () => {
    assert.strictEqual(configuredLnurlDomain(), undefined);
    Config.BREEZ_LNURL_DOMAIN = '   ';
    assert.strictEqual(configuredLnurlDomain(), undefined);
  });

  it('is the trimmed domain in lower case', () => {
    Config.BREEZ_LNURL_DOMAIN = ' Pay.Example ';
    assert.strictEqual(configuredLnurlDomain(), 'pay.example');
  });

  it('is the host of a base URL', () => {
    Config.BREEZ_LNURL_DOMAIN = 'https://pay.example/';
    assert.strictEqual(configuredLnurlDomain(), 'pay.example');
    Config.BREEZ_LNURL_DOMAIN = 'http://localhost:8080';
    assert.strictEqual(configuredLnurlDomain(), 'localhost:8080');
  });
});

describe('isOnConfiguredLnurlDomain', () => {
  it('accepts every address when no domain is configured', () => {
    assert.strictEqual(isOnConfiguredLnurlDomain('name@any.example'), true);
  });

  it('accepts only addresses on the configured domain', () => {
    Config.BREEZ_LNURL_DOMAIN = 'pay.example';
    assert.strictEqual(isOnConfiguredLnurlDomain('name@pay.example'), true);
    assert.strictEqual(isOnConfiguredLnurlDomain(' name@PAY.example '), true);
    assert.strictEqual(isOnConfiguredLnurlDomain('name@old.example'), false);
    assert.strictEqual(isOnConfiguredLnurlDomain('name@sub.pay.example'), false);
    assert.strictEqual(isOnConfiguredLnurlDomain('name@pay.example.evil'), false);
    assert.strictEqual(isOnConfiguredLnurlDomain('pay.example'), false);
    assert.strictEqual(isOnConfiguredLnurlDomain('name@'), false);
  });
});

describe('lightningAddressName', () => {
  it('is the part before the domain', () => {
    assert.strictEqual(lightningAddressName('0123456789abcdef@old.example'), '0123456789abcdef');
  });

  it('is undefined for anything that is not a Lightning address', () => {
    assert.strictEqual(lightningAddressName(undefined), undefined);
    assert.strictEqual(lightningAddressName(''), undefined);
    assert.strictEqual(lightningAddressName('@old.example'), undefined);
    assert.strictEqual(lightningAddressName('old.example'), undefined);
  });
});

describe('trustsSparkAddress', () => {
  it('trusts no domain by default', () => {
    assert.deepStrictEqual([...SPARK_ADDRESS_TRUSTED_DOMAINS], []);
  });

  it.each(['lightning.space', 'dev.lightning.space', 'LIGHTNING.SPACE'])('does not trust %s', domain => {
    assert.strictEqual(trustsSparkAddress(domain), false);
  });

  it('does not follow BREEZ_LNURL_DOMAIN', () => {
    Config.BREEZ_LNURL_DOMAIN = 'lightning.space';
    assert.strictEqual(trustsSparkAddress('lightning.space'), false);
  });

  it('trusts exactly the listed domains, in any case', () => {
    const list = ['pay.example'];
    assert.strictEqual(trustsSparkAddress('pay.example', list), true);
    assert.strictEqual(trustsSparkAddress('PAY.Example', list), true);
    assert.strictEqual(trustsSparkAddress('sub.pay.example', list), false);
    assert.strictEqual(trustsSparkAddress('pay.example.evil', list), false);
    assert.strictEqual(trustsSparkAddress('', list), false);
    assert.strictEqual(trustsSparkAddress(undefined, list), false);
  });
});
