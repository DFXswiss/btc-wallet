import * as bitcoin from 'bitcoinjs-lib';
import loc from '../loc';

type TransactionOutput = { address?: string; script?: Buffer };
type FormattedOutput = { label?: string; text: string };

const OP_RETURN = 0x6a;

/**
 * Readable form of a transaction output: its address, or for an output without one a label and the public key or script.
 */
export function formatTransactionOutput({ address, script }: TransactionOutput): FormattedOutput {
  if (address) return { text: address };

  const hex = script?.toString('hex') ?? '';
  if (!script || !hex) return { label: loc.send.output_script, text: loc.send.output_empty };
  if (script[0] === OP_RETURN) return { label: loc.send.output_data, text: hex };
  try {
    const { pubkey } = bitcoin.payments.p2pk({ output: script });
    // bitcoinjs checks the key and OP_CHECKSIG, but not the opcode that pushes the key
    if (pubkey && script[0] === pubkey.length) return { label: loc.send.output_public_key, text: pubkey.toString('hex') };
  } catch (_) {} // not P2PK
  return { label: loc.send.output_script, text: hex };
}
