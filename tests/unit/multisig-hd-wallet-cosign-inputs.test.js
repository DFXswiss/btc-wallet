import assert from 'assert';
import * as bip39 from 'bip39';
import BIP32Factory from 'bip32';
import { MultisigHDWallet } from '../../class/';
import ecc from '../../blue_modules/noble_ecc';
import { buildToSignPsbt, extractSimpleSignatureFromPsbt, verifyBip322Signature } from '../../class/bip322';
const bitcoin = require('bitcoinjs-lib');
const bip32 = BIP32Factory(ecc);

// Throwaway mnemonics, made of fixed entropy for this test only.
const MNEMONIC_A = bip39.entropyToMnemonic('a1'.repeat(16));
const MNEMONIC_B = bip39.entropyToMnemonic('b2'.repeat(16));
const MNEMONIC_C = bip39.entropyToMnemonic('c3'.repeat(16));

const FORMATS = {
  p2wsh: MultisigHDWallet.PATH_NATIVE_SEGWIT,
  'p2sh-p2wsh': MultisigHDWallet.PATH_WRAPPED_SEGWIT,
  p2sh: MultisigHDWallet.PATH_LEGACY,
};
const DESTINATION = '13HaCAB4jf7FYSZexJxoczyDDnutzZigjS';
const REFUSED = { code: 'PSBT_INPUT_NOT_IN_VAULT' };

/**
 * 2-of-3 vault as one device holds it: a cosigner with `mine` is stored with its seed, the others as xpub.
 */
const makeVault = (format, mine, overrides = [{}, {}, {}]) => {
  const w = new MultisigHDWallet();
  w.setDerivationPath(FORMATS[format]);
  w.setM(2);
  [MNEMONIC_A, MNEMONIC_B, MNEMONIC_C].forEach((mnemonic, i) => {
    const { path, passphrase } = overrides[i];
    if (mine.includes(mnemonic) && !path) {
      w.addCosigner(mnemonic, undefined, undefined, passphrase);
    } else {
      const xpub = MultisigHDWallet.seedToXpub(mnemonic, path || FORMATS[format], passphrase);
      w.addCosigner(xpub, MultisigHDWallet.mnemonicToFingerprint(mnemonic, passphrase), path);
      // as the app does it for a key with its own path
      if (mine.includes(mnemonic)) w.replaceCosignerXpubWithSeed(i + 1, mnemonic, passphrase);
    }
  });
  return w;
};

const fundingTx = (script, value, salt) => {
  const tx = new bitcoin.Transaction();
  tx.version = 2;
  tx.addInput(Buffer.alloc(32, salt), 0);
  tx.addOutput(Buffer.from([0x6a]), 0); // so that the spent output is not the first one
  tx.addOutput(script, value);
  return tx;
};

/**
 * Input data for an address of the vault, built from the seeds alone and not with the code under test.
 */
const vaultInput = (format, internal, index, { overrides = [{}, {}, {}], salt = 1, value = 100000 } = {}) => {
  const bip32Derivation = [MNEMONIC_A, MNEMONIC_B, MNEMONIC_C].map((mnemonic, i) => {
    const root = bip32.fromSeed(bip39.mnemonicToSeedSync(mnemonic, overrides[i].passphrase));
    const path = `${overrides[i].path || FORMATS[format]}/${internal}/${index}`;
    return { masterFingerprint: Buffer.from(root.fingerprint), path, pubkey: Buffer.from(root.derivePath(path).publicKey) };
  });
  const p2ms = bitcoin.payments.p2ms({ m: 2, pubkeys: bip32Derivation.map(d => d.pubkey).sort(Buffer.compare) });
  const p2wsh = bitcoin.payments.p2wsh({ redeem: p2ms });

  let script;
  const scripts = {};
  if (format === 'p2wsh') {
    script = p2wsh.output;
    scripts.witnessScript = p2ms.output;
  } else if (format === 'p2sh-p2wsh') {
    script = bitcoin.payments.p2sh({ redeem: p2wsh }).output;
    scripts.witnessScript = p2ms.output;
    scripts.redeemScript = p2wsh.output;
  } else {
    script = bitcoin.payments.p2sh({ redeem: p2ms }).output;
    scripts.redeemScript = p2ms.output;
  }

  const tx = fundingTx(script, value, salt);
  const input = { hash: tx.getId(), index: 1, bip32Derivation, ...scripts, nonWitnessUtxo: tx.toBuffer() };
  if (format !== 'p2sh') input.witnessUtxo = { script, value };
  return input;
};

/**
 * Single-key P2WPKH input, with derivation data cosigner A can match.
 */
const singleKeyInput = () => {
  const root = bip32.fromSeed(bip39.mnemonicToSeedSync(MNEMONIC_A));
  const path = "m/84'/0'/0'/0/0";
  const pubkey = Buffer.from(root.derivePath(path).publicKey);
  const { output } = bitcoin.payments.p2wpkh({ pubkey });
  const tx = fundingTx(output, 50000, 99);
  return {
    hash: tx.getId(),
    index: 1,
    witnessUtxo: { script: output, value: 50000 },
    nonWitnessUtxo: tx.toBuffer(),
    bip32Derivation: [{ masterFingerprint: Buffer.from(root.fingerprint), path, pubkey }],
  };
};

const makePsbt = inputs => {
  const psbt = new bitcoin.Psbt();
  inputs.forEach(input => psbt.addInput(input));
  psbt.addOutput({ address: DESTINATION, value: 40000 });
  return bitcoin.Psbt.fromBase64(psbt.toBase64()); // as it arrives from a co-signer
};

const omit = (input, ...keys) => Object.fromEntries(Object.entries(input).filter(([key]) => !keys.includes(key)));

const signatureCounts = psbt => psbt.data.inputs.map(input => (input.partialSig || []).length);

const assertRefused = (wallet, psbt) => {
  const before = psbt.toBase64();
  assert.throws(() => wallet.cosignPsbt(psbt), REFUSED);
  assert.strictEqual(psbt.toBase64(), before, 'a refused PSBT must stay unchanged');
  assert.strictEqual(wallet.canSignThisPsbt(psbt), false);
  assert.strictEqual(wallet.ownsAllPsbtInputs(psbt), false);
};

/** Signs on the device of cosigner A, then on the one of cosigner B, and expects a final transaction. */
const assertCosignedToThreshold = (format, inputs, overrides) => {
  const psbt = makePsbt(inputs);
  const first = makeVault(format, [MNEMONIC_A], overrides);
  const second = makeVault(format, [MNEMONIC_B], overrides);

  assert.strictEqual(first.canSignThisPsbt(psbt), true);
  assert.strictEqual(first.cosignPsbt(psbt).tx, false);
  assert.deepStrictEqual(
    signatureCounts(psbt),
    inputs.map(() => 1),
  );

  const received = bitcoin.Psbt.fromBase64(psbt.toBase64());
  assert.strictEqual(second.canSignThisPsbt(received), true);
  const { tx } = second.cosignPsbt(received);
  assert.ok(tx, 'must be final at the threshold');
  assert.strictEqual(tx.ins.length, inputs.length);
};

describe('MultisigHDWallet co-signs only PSBTs whose inputs all belong to the vault', () => {
  describe.each(Object.keys(FORMATS))('%s', format => {
    it('refuses a PSBT with an additional single-key input, in any position', () => {
      const wallet = makeVault(format, [MNEMONIC_A]);
      const own = vaultInput(format, 0, 0);
      assertRefused(wallet, makePsbt([own, singleKeyInput()]));
      assertRefused(wallet, makePsbt([singleKeyInput(), own]));
      assertRefused(wallet, makePsbt([own, singleKeyInput(), vaultInput(format, 1, 2, { salt: 2 })]));
      assertRefused(wallet, makePsbt([singleKeyInput()]));
    });

    it('refuses an input that has the derivations and scripts of the vault but spends another script', () => {
      const wallet = makeVault(format, [MNEMONIC_A]);
      const other = singleKeyInput();
      const own = vaultInput(format, 0, 0);
      const { bip32Derivation, witnessScript, redeemScript } = own;
      const scripts = { ...(witnessScript && { witnessScript }), ...(redeemScript && { redeemScript }) };
      const derivations = [...other.bip32Derivation, ...bip32Derivation];

      assertRefused(wallet, makePsbt([own, { ...other, bip32Derivation }]));
      assertRefused(wallet, makePsbt([own, { ...other, bip32Derivation: derivations }]));

      const psbt = makePsbt([own, { ...other, bip32Derivation: derivations }]);
      Object.assign(psbt.data.inputs[1], scripts);
      assertRefused(wallet, psbt);
    });

    it('refuses an input whose redeem or witness script is missing or not the one of the vault', () => {
      const wallet = makeVault(format, [MNEMONIC_A]);
      const elsewhere = vaultInput(format, 0, 1);
      for (const key of ['redeemScript', 'witnessScript']) {
        const psbt = makePsbt([vaultInput(format, 0, 0)]);
        const input = psbt.data.inputs[0];
        if (input[key]) {
          delete input[key];
          assertRefused(wallet, psbt);
        }
        input[key] = elsewhere[key] || Buffer.from([0x51]);
        assertRefused(wallet, psbt);
      }
    });

    it('refuses an input without data on the output it spends', () => {
      const wallet = makeVault(format, [MNEMONIC_A]);
      const bare = omit(vaultInput(format, 0, 0, { salt: 2 }), 'witnessUtxo', 'nonWitnessUtxo');
      assertRefused(wallet, makePsbt([bare]));
      assertRefused(wallet, makePsbt([vaultInput(format, 0, 0), bare]));
    });

    it('refuses an input whose previous transaction is not the one it spends', () => {
      const wallet = makeVault(format, [MNEMONIC_A]);
      const own = vaultInput(format, 0, 0);
      // the previous transaction pays the same address, but has another txid
      const psbt = makePsbt([own]);
      psbt.data.inputs[0].nonWitnessUtxo = vaultInput(format, 0, 0, { salt: 7 }).nonWitnessUtxo;
      assertRefused(wallet, psbt);

      const garbage = makePsbt([own]);
      garbage.data.inputs[0].nonWitnessUtxo = Buffer.from('00', 'hex');
      assertRefused(wallet, garbage);
    });

    it('refuses an input that spends another output of the previous transaction', () => {
      const wallet = makeVault(format, [MNEMONIC_A]);
      for (const index of [0, 2]) {
        const psbt = makePsbt([{ ...vaultInput(format, 0, 0), index }]);
        assertRefused(wallet, psbt);
      }
    });

    it('refuses an input whose derivations point nowhere', () => {
      const wallet = makeVault(format, [MNEMONIC_A]);
      const own = vaultInput(format, 0, 5);
      const withPath = path => ({ ...own, bip32Derivation: own.bip32Derivation.map(d => ({ ...d, path })) });
      for (const path of ['m', "m/0/5'", 'm/0/4', 'm/1/5']) assertRefused(wallet, makePsbt([withPath(path)]));

      // 2 is not the change chain, even if the input spends the change script at that index
      const change = vaultInput(format, 1, 5);
      change.bip32Derivation.forEach(d => (d.path = 'm/2/5'));
      assertRefused(wallet, makePsbt([change]));

      assertRefused(wallet, makePsbt([omit(own, 'bip32Derivation')]));
    });

    it('refuses an input of another vault', () => {
      const wallet = makeVault(format, [MNEMONIC_A]);
      const others = [{}, {}, { passphrase: 'another vault' }];
      assertRefused(wallet, makePsbt([vaultInput(format, 0, 0), vaultInput(format, 0, 0, { overrides: others, salt: 3 })]));
    });

    it('co-signs several inputs up to the threshold', () => {
      assertCosignedToThreshold(format, [
        vaultInput(format, 0, 0, { salt: 1 }),
        vaultInput(format, 1, 3, { salt: 2 }),
        vaultInput(format, 0, 0, { salt: 3 }),
      ]);
    });

    it('co-signs an input at an index this device has not seen, without remembering it', () => {
      const wallet = makeVault(format, [MNEMONIC_A]);
      const inputs = [vaultInput(format, 0, 54321), vaultInput(format, 1, 2147483647, { salt: 2 })];
      const psbt = makePsbt(inputs);
      wallet.cosignPsbt(psbt);
      assert.deepStrictEqual(signatureCounts(psbt), [1, 1]);
      assert.deepStrictEqual(Object.keys(wallet.external_addresses_cache), []);
      assert.deepStrictEqual(Object.keys(wallet.internal_addresses_cache), []);
      assertCosignedToThreshold(format, inputs);
    });

    it('co-signs when fingerprints and path prefixes are wrong', () => {
      const inputs = [vaultInput(format, 0, 4), vaultInput(format, 1, 6, { salt: 2 })];
      for (const input of inputs) {
        input.bip32Derivation = input.bip32Derivation.map((d, i) => ({
          masterFingerprint: Buffer.alloc(4, i),
          path: d.path.replace(/^.*(\/\d+\/\d+)$/, i === 1 ? "m/1'$1" : 'm$1'),
          pubkey: d.pubkey,
        }));
      }
      assertCosignedToThreshold(format, inputs);
    });

    it('co-signs with a path and a passphrase per cosigner', () => {
      const overrides = [{ path: "m/47'/0'/0'/1'", passphrase: 'one' }, { path: "m/46'/0'/0'/1'" }, { passphrase: 'three' }];
      const inputs = [vaultInput(format, 0, 0, { overrides }), vaultInput(format, 1, 1, { overrides, salt: 2 })];
      assertCosignedToThreshold(format, inputs, overrides);
    });

    it('leaves the signatures as they are when the same key co-signs again', () => {
      const wallet = makeVault(format, [MNEMONIC_A]);
      const psbt = makePsbt([vaultInput(format, 0, 0)]);
      wallet.cosignPsbt(psbt);
      const once = psbt.toBase64();
      assert.strictEqual(wallet.cosignPsbt(psbt).tx, false);
      assert.strictEqual(psbt.toBase64(), once);
    });

    it('knows the inputs of a vault without a local key, but cannot sign them', () => {
      const wallet = makeVault(format, []);
      const psbt = makePsbt([vaultInput(format, 0, 0)]);
      assert.strictEqual(wallet.ownsAllPsbtInputs(psbt), true);
      assert.strictEqual(wallet.canSignThisPsbt(psbt), false);
      assert.strictEqual(wallet.cosignPsbt(psbt).tx, false);
      assert.deepStrictEqual(signatureCounts(psbt), [0]);
    });

    it.each([0, 1])('knows a finalized input by the address it spends, and signs the other one (finalized: %i)', finalized => {
      const wallet = makeVault(format, [MNEMONIC_A]);
      const psbt = makePsbt([vaultInput(format, 0, 0), vaultInput(format, 1, 1, { salt: 2 })]);
      makeVault(format, [MNEMONIC_B]).cosignPsbt(psbt);
      const rootC = bip32.fromSeed(bip39.mnemonicToSeedSync(MNEMONIC_C));
      psbt.signInputHD(finalized, rootC).finalizeInput(finalized);
      const received = bitcoin.Psbt.fromBase64(psbt.toBase64());
      assert.strictEqual(received.data.inputs[finalized].bip32Derivation, undefined);
      assert.strictEqual(wallet.canSignThisPsbt(received), true);
      assert.strictEqual(wallet.calculateHowManySignaturesWeHaveFromPsbt(received), 1);

      assert.strictEqual(wallet.cosignPsbt(received).tx.ins.length, 2);
      assert.strictEqual(wallet.calculateHowManySignaturesWeHaveFromPsbt(received), 2);
    });

    it('refuses a finalized input of another wallet', () => {
      const wallet = makeVault(format, [MNEMONIC_A]);
      const other = makePsbt([vaultInput(format, 0, 0), singleKeyInput()]);
      other.signInputHD(1, bip32.fromSeed(bip39.mnemonicToSeedSync(MNEMONIC_A))).finalizeInput(1);
      assertRefused(wallet, other);
    });

    it('co-signs a transaction the vault itself created', () => {
      const wallet = makeVault(format, [MNEMONIC_A]);
      const { hash, index, nonWitnessUtxo } = vaultInput(format, 0, 0);
      const utxo = {
        address: wallet._getExternalAddressByIndex(0),
        txId: hash,
        txid: hash,
        vout: index,
        value: 100000,
        txhex: nonWitnessUtxo.toString('hex'),
      };
      const change = wallet._getInternalAddressByIndex(0);
      const { psbt } = wallet.createTransaction([utxo], [{ address: DESTINATION, value: 20000 }], 1, change);
      assert.deepStrictEqual(signatureCounts(psbt), [1]);

      const { tx } = makeVault(format, [MNEMONIC_B]).cosignPsbt(bitcoin.Psbt.fromBase64(psbt.toBase64()));
      assert.ok(tx);
    });
  });

  it.each(['p2wsh', 'p2sh-p2wsh'])('%s: refuses a witnessUtxo that the previous transaction does not confirm', format => {
    const wallet = makeVault(format, [MNEMONIC_A]);
    const own = vaultInput(format, 0, 0);
    assertRefused(wallet, makePsbt([omit(own, 'nonWitnessUtxo')]));

    // describes an output of the vault, but spends another one
    const { hash, index, nonWitnessUtxo } = singleKeyInput();
    assertRefused(wallet, makePsbt([own, { ...omit(own, 'nonWitnessUtxo'), hash, index }]));
    assertRefused(wallet, makePsbt([own, { ...own, hash, index, nonWitnessUtxo }]));

    const otherValue = makePsbt([own]);
    otherValue.data.inputs[0].witnessUtxo = { ...own.witnessUtxo, value: 1 };
    assertRefused(wallet, otherValue);
  });

  it.each(['p2wsh', 'p2sh-p2wsh'])('%s: counts the value of every input in the fee, with and without witnessUtxo', format => {
    const psbt = makePsbt([vaultInput(format, 0, 0), omit(vaultInput(format, 0, 1, { salt: 2 }), 'witnessUtxo')]);
    assert.strictEqual(makeVault(format, []).calculateFeeFromPsbt(psbt), 160000);
  });

  it('keeps the addresses of a setup file with a path for a seed, and co-signs for them', () => {
    const path = FORMATS.p2wsh;
    const xpubLine = mnemonic => `${MultisigHDWallet.mnemonicToFingerprint(mnemonic)}: ${MultisigHDWallet.seedToXpub(mnemonic, path)}\n`;
    const wallet = new MultisigHDWallet();
    wallet.setSecret(
      `Policy: 2 of 3\nDerivation: ${path}\nFormat: P2WSH\n\n# derivation: m/47'/0'/0'/1'\nseed: ${MNEMONIC_A}\n` +
        xpubLine(MNEMONIC_B) +
        xpubLine(MNEMONIC_C),
    );

    // the addresses have the seed at the default path
    const inputs = [vaultInput('p2wsh', 0, 0), vaultInput('p2wsh', 1, 0, { salt: 2 })];
    const [receive, change] = inputs.map(input => bitcoin.address.fromOutputScript(input.witnessUtxo.script));
    assert.strictEqual(wallet._getExternalAddressByIndex(0), receive);
    assert.strictEqual(wallet._getInternalAddressByIndex(0), change);

    const psbt = makePsbt(inputs);
    wallet.cosignPsbt(psbt);
    assert.deepStrictEqual(signatureCounts(psbt), [1, 1]);
    assert.strictEqual(wallet.hasCosignerSignedPSBT(psbt), true);

    // scripts with the seed at the other path are not the ones of these addresses
    const overrides = [{ path: "m/47'/0'/0'/1'" }, {}, {}];
    assertRefused(wallet, makePsbt([vaultInput('p2wsh', 0, 0, { overrides })]));
  });

  it('p2sh: needs the previous transaction, witnessUtxo alone is not enough', () => {
    const wallet = makeVault('p2sh', [MNEMONIC_A]);
    const { nonWitnessUtxo, ...input } = vaultInput('p2sh', 0, 0);
    const { script, value } = bitcoin.Transaction.fromBuffer(nonWitnessUtxo).outs[1];
    assertRefused(wallet, makePsbt([{ ...input, witnessUtxo: { script, value } }]));
  });

  it('refuses a PSBT without inputs', () => {
    assertRefused(makeVault('p2wsh', [MNEMONIC_A]), new bitcoin.Psbt());
  });

  it('co-signs a BIP-322 request up to the threshold', () => {
    const { witnessUtxo, witnessScript, bip32Derivation } = vaultInput('p2wsh', 0, 0);
    const message = 'sign-in request';
    const psbt = buildToSignPsbt({ message, addressScriptPubKey: witnessUtxo.script, witnessScript, bip32Derivation });

    const first = makeVault('p2wsh', [MNEMONIC_A]);
    assert.strictEqual(first.canSignThisPsbt(psbt), true);
    assert.strictEqual(first.cosignPsbt(psbt).tx, false);
    const received = bitcoin.Psbt.fromBase64(psbt.toBase64());
    assert.ok(makeVault('p2wsh', [MNEMONIC_B]).cosignPsbt(received).tx);

    const address = first._getExternalAddressByIndex(0);
    assert.strictEqual(verifyBip322Signature(message, address, extractSimpleSignatureFromPsbt(received)), true);
  });
});
