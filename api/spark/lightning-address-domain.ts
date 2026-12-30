import Config from 'react-native-config';

/**
 * Host of the LNURL server Spark registers Lightning addresses on (BREEZ_LNURL_DOMAIN), in lower case.
 * Undefined when none is configured: the SDK default server is used then, and its domain is not known to the app.
 */
export function configuredLnurlDomain(): string | undefined {
  const raw = Config.BREEZ_LNURL_DOMAIN?.trim();
  if (!raw) return undefined;
  // The SDK also accepts a base URL with a scheme; the address domain is its host.
  const host = raw
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .split('/')[0]
    .toLowerCase();
  return host || undefined;
}

function splitLightningAddress(address: string): { username: string; domain: string } | undefined {
  const trimmed = address.trim();
  const at = trimmed.lastIndexOf('@');
  if (at <= 0 || at === trimmed.length - 1) return undefined;
  return { username: trimmed.slice(0, at), domain: trimmed.slice(at + 1).toLowerCase() };
}

/** The name part of a Lightning address, or undefined when it is not one. */
export function lightningAddressName(address: string | undefined): string | undefined {
  return address ? splitLightningAddress(address)?.username : undefined;
}

/**
 * Whether a Lightning address is served by the configured LNURL server.
 * Always true without a configured domain, so the app keeps whatever address the SDK default server gave.
 */
export function isOnConfiguredLnurlDomain(address: string): boolean {
  const domain = configuredLnurlDomain();
  if (!domain) return true;
  return splitLightningAddress(address)?.domain === domain;
}
