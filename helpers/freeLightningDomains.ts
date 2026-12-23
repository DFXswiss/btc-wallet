export const isFreeDomain = (domain: string) => {
  if (!domain || typeof domain !== 'string') return false;

  const freeDomains = ['lightning.space', 'dev.lightning.space'];
  return freeDomains.includes(domain.toLowerCase());
};

export const isInternalDomain = (domain: string) => {
  if (!domain || typeof domain !== 'string') return false;

  const internalDomains = ['dfx.swiss', 'api.dfx.swiss', 'dev.dfx.swiss', 'dev.api.dfx.swiss'];
  return internalDomains.some(d => domain.toLowerCase().includes(d));
};

/**
 * Lightning-address domains whose LNURL-pay response may carry a `sparkAddress` the wallet pays directly.
 * Empty: no trusted LNURL server publishes Spark addresses at the moment, so every Lightning address is paid
 * through its LNURL invoice. A domain is added here explicitly once its server does.
 */
export const SPARK_ADDRESS_TRUSTED_DOMAINS: readonly string[] = [];

export const trustsSparkAddress = (domain: string, trustedDomains: readonly string[] = SPARK_ADDRESS_TRUSTED_DOMAINS) => {
  if (!domain || typeof domain !== 'string') return false;

  return trustedDomains.includes(domain.toLowerCase());
};
