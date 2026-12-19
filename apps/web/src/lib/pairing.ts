export function desktopPairingUrl(pairingUrl: string) {
  return `t3code://pair?${new URLSearchParams({ pairingUrl })}`;
}
