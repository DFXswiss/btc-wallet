import * as bitcoin from 'bitcoinjs-lib';

type VaultWallet = { weOwnAddress: (address: string) => boolean };

type PsbtSummary = {
  inputs: { outpoint: string; value?: number }[];
  outputs: { address?: string; script: Buffer; value: number; isVault: boolean }[];
  /** undefined when the amount of at least one input is unknown */
  inputTotal?: number;
  sent: number;
  backToVault: number;
  /** undefined when it cannot be calculated from the inputs */
  fee?: number;
};

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/**
 * Amount of one input in satoshis, or undefined if the PSBT does not establish it. Only the previous transaction does:
 * it has to be attached, match the txid being spent and not be contradicted by witnessUtxo.
 */
const getInputValue = (psbt: bitcoin.Psbt, index: number): number | undefined => {
  const { hash, index: vout } = psbt.txInputs[index];
  const { nonWitnessUtxo, witnessUtxo } = psbt.data.inputs[index];
  if (!nonWitnessUtxo) return undefined;

  try {
    const previousTx = bitcoin.Transaction.fromBuffer(nonWitnessUtxo);
    const value = previousTx.getHash().equals(hash) ? previousTx.outs[vout]?.value : undefined;
    return witnessUtxo && witnessUtxo.value !== value ? undefined : value;
  } catch (_) {
    return undefined;
  }
};

/**
 * Every input and output of a multisig transaction with the totals: inputTotal = sent + backToVault + fee.
 * An output belongs to the vault only if the wallet derives its address itself.
 */
export function summarizeMultisigPsbt(psbt: bitcoin.Psbt, wallet: VaultWallet): PsbtSummary {
  const inputs = psbt.txInputs.map((input, index) => ({
    outpoint: `${Buffer.from(input.hash).reverse().toString('hex')}:${input.index}`,
    value: getInputValue(psbt, index),
  }));
  const outputs = psbt.txOutputs.map(({ address, script, value }) => ({
    address,
    script,
    value,
    isVault: Boolean(address && wallet.weOwnAddress(address)),
  }));

  const inputValues = inputs.map(input => input.value).filter((value): value is number => value !== undefined);
  const inputTotal = inputValues.length === inputs.length ? sum(inputValues) : undefined;
  const sent = sum(outputs.filter(output => !output.isVault).map(output => output.value));
  const backToVault = sum(outputs.filter(output => output.isVault).map(output => output.value));
  const fee = inputTotal !== undefined && inputTotal >= sent + backToVault ? inputTotal - sent - backToVault : undefined;

  return { inputs, outputs, inputTotal, sent, backToVault, fee };
}
