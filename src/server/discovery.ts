/**
 * mDNS advertisement and LAN address detection, so the phone is not asked to
 * remember an IP address that DHCP will change next month.
 */
import { networkInterfaces } from 'node:os';
import { Bonjour, type Service } from 'bonjour-service';
import { logger } from '../logger.js';

const log = logger('discovery');

/**
 * Best guess at the address a phone should use. Prefers a private IPv4 on a
 * real interface, skipping loopback and the virtual adapters Docker/WSL/VPNs
 * leave behind — those are reachable from this machine but not from the sofa.
 */
export function lanAddress(): string {
  const candidates: { address: string; score: number }[] = [];

  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    for (const entry of addresses ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;

      const lower = name.toLowerCase();
      const virtual = /vethernet|virtualbox|vmware|docker|wsl|loopback|tailscale|zerotier/.test(lower);
      const wireless = /wi-?fi|wlan|wireless/.test(lower);
      const wired = /ethernet|eth|lan/.test(lower);

      let score = 0;
      if (virtual) score -= 100;
      if (wired) score += 10;
      if (wireless) score += 8;
      if (/^192\.168\./.test(entry.address)) score += 5;
      else if (/^10\./.test(entry.address)) score += 4;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(entry.address)) score += 3;
      if (/^169\.254\./.test(entry.address)) score -= 50;

      candidates.push({ address: entry.address, score });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.address ?? '127.0.0.1';
}

export class Discovery {
  private bonjour: Bonjour | null = null;
  private service: Service | null = null;

  start(port: number): void {
    try {
      this.bonjour = new Bonjour();
      this.service = this.bonjour.publish({
        name: 'holox',
        type: 'holox',
        protocol: 'tcp',
        port,
        txt: { path: '/' },
      });
      log.info(`advertising holox.local on port ${port}`);
    } catch (err) {
      // Discovery is a convenience; the QR code carries the raw IP regardless.
      log.warn('mDNS unavailable; use the IP address shown on the TV', err);
    }
  }

  stop(): void {
    try {
      this.service?.stop?.();
      this.bonjour?.destroy();
    } catch {
      // Nothing useful to do while shutting down.
    }
    this.service = null;
    this.bonjour = null;
  }
}
