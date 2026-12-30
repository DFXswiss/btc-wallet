import { useCallback } from 'react';
import { useSparkContext } from '../api/spark/contexts/spark.context';
import type { OnChainMnemonicWallet } from '../api/spark/contexts/spark.context';

/**
 * Adds the Lightning wallet of a seed (the home add button): the Spark wallet, which brings back a Spark wallet
 * the seed already had. lightning.space was discontinued, so no lightning.space account is looked up.
 */
export function useLightningRecovery(): {
  addLightningWallet: (wallet?: OnChainMnemonicWallet) => Promise<void>;
} {
  const { createSparkWallet } = useSparkContext();

  const addLightningWallet = useCallback(
    async (wallet?: OnChainMnemonicWallet): Promise<void> => {
      await createSparkWallet(wallet);
    },
    [createSparkWallet],
  );

  return { addLightningWallet };
}
