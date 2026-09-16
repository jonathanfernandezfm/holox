import { describe, expect, it } from 'vitest';
import { firewallAllows, parsePowercfg } from '../src/system/preflight.js';

describe('firewallAllows', () => {
  it('passes a rule that lets TCP in on the port from a private network', () => {
    expect(firewallAllows('True|Inbound|Allow|Private|TCP|8722', 8722)).toBe(true);
    expect(firewallAllows('True|Inbound|Allow|Domain, Private|TCP|8722', 8722)).toBe(true);
    expect(firewallAllows('True|Inbound|Allow|Any|TCP|8722', 8722)).toBe(true);
  });

  it('fails when there is no rule', () => {
    expect(firewallAllows('', 8722)).toBe(false);
  });

  it('fails a rule that is disabled, blocks, is public-only, or is for another port', () => {
    expect(firewallAllows('False|Inbound|Allow|Private|TCP|8722', 8722)).toBe(false);
    expect(firewallAllows('True|Inbound|Block|Private|TCP|8722', 8722)).toBe(false);
    expect(firewallAllows('True|Inbound|Allow|Public|TCP|8722', 8722)).toBe(false);
    expect(firewallAllows('True|Inbound|Allow|Private|TCP|8723', 8722)).toBe(false);
    expect(firewallAllows('True|Inbound|Allow|Private|UDP|8722', 8722)).toBe(false);
  });

  it('passes when any one of several rules does', () => {
    expect(firewallAllows('False|Inbound|Allow|Private|TCP|8722\r\nTrue|Inbound|Allow|Private|TCP|8722', 8722)).toBe(true);
  });
});

describe('parsePowercfg', () => {
  // Real output from a Spanish Windows: the labels are translated, the values are not.
  const SPANISH = `GUID de plan de energía: 381b4222-f694-41f0-9685-ff5bb260df2e  (Equilibrado)
  GUID de subgrupo: 238c9fa8-0aad-41ed-83f4-97be242c8f20  (Suspender)
    GUID de configuración de energía: 29f6c1db-86da-48c5-9fdb-f2b67b1f44da  (Suspender tras)
      Mínima configuración posible: 0x00000000
      Máxima configuración posible: 0xffffffff
      Incremento de configuración posible: 0x00000001
      Unidades de configuración posibles: Segundos:
    Índice de configuración de corriente alterna actual: 0x0000012c
    Índice de configuración de corriente continua actual: 0x00000258
`;

  it('reads the current AC and DC values by position', () => {
    expect(parsePowercfg(SPANISH)).toEqual({ ac: 300, dc: 600 });
  });

  it('returns null for output it does not recognise', () => {
    expect(parsePowercfg('Invalid Parameters -- try "/?" for help')).toBeNull();
  });
});
