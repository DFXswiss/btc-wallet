import * as bitcoin from 'bitcoinjs-lib';

type VaultWallet = { weOwnAddress: (address: string) => boolean };

type PsbtSummary = {
  /** outputs that do not go back to the vault, without those that have neither an address nor an amount */
  recipients: { address?: string; value: number }[];
  sent: number;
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
 * Recipients, amount sent and fee of a multisig transaction.
 * An output belongs to the vault only if the wallet derives its address itself.
 */
export function summarizeMultisigPsbt(psbt: bitcoin.Psbt, wallet: VaultWallet): PsbtSummary {
  const outputs = psbt.txOutputs;
  const recipients = outputs
    .filter(({ address, value }) => (address ? !wallet.weOwnAddress(address) : value > 0))
    .map(({ address, value }) => ({ address, value }));
  const sent = sum(recipients.map(recipient => recipient.value));

  const inputValues = psbt.txInputs.map((_, index) => getInputValue(psbt, index));
  const knownInputValues = inputValues.filter((value): value is number => value !== undefined);
  const difference = sum(knownInputValues) - sum(outputs.map(output => output.value));
  const fee = knownInputValues.length === inputValues.length && difference >= 0 ? difference : undefined;

  return { recipients, sent, fee };
}
