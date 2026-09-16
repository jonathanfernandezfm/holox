/**
 * Everything that has to be true of the machine before holox is worth starting,
 * checked in one pass so holox.exe can say what is wrong in plain words instead
 * of leaving a black TV and a phone that will not connect.
 *
 * A check fails only when holox cannot run at all. Anything that merely breaks
 * part of it — the phone cannot reach the TV, the laptop will fall asleep — is
 * a warning, because the TV side still works and a box that refuses to start
 * over a power setting is worse than one that starts and says so.
 *
 * Where Windows can be fixed from here, the result carries the PowerShell that
 * fixes it. Nothing is changed without the caller asking.
 */
import { execFile } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { loadSettings, loadSources, type Settings, type SourceConfig } from '../config.js';
import { devToolsAlive } from '../browser/launcher.js';
import { lanAddress } from '../server/discovery.js';

export type Status = 'ok' | 'warn' | 'fail';

export interface Fix {
  /** PowerShell that makes the check pass. */
  script: string;
  /** Whether it needs an elevated shell. */
  admin: boolean;
}

export interface CheckResult {
  name: string;
  status: Status;
  detail: string;
  fix?: Fix;
}

export interface Preflight {
  results: CheckResult[];
  /** holox is already answering on its port; starting again would only fail. */
  alreadyRunning: boolean;
}

const ok = (name: string, detail: string): CheckResult => ({ name, status: 'ok', detail });
const warn = (name: string, detail: string, fix?: Fix): CheckResult => ({ name, status: 'warn', detail, fix });
const fail = (name: string, detail: string): CheckResult => ({ name, status: 'fail', detail });

/** Run a PowerShell snippet and return its trimmed stdout. */
export function powershell(script: string, timeoutMs = 20_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: timeoutMs },
      (err, stdout) => (err ? reject(err) : resolve(stdout.trim())),
    );
  });
}

/** PowerShell single-quoted string literal. */
const psQuote = (value: string): string => `'${value.replace(/'/g, "''")}'`;

async function portInUse(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once('error', () => resolve(true));
    probe.once('listening', () => probe.close(() => resolve(false)));
    probe.listen(port, host);
  });
}

async function holoxAnswering(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = (await response.json()) as { ok?: unknown };
    return body.ok === true;
  } catch {
    return false;
  }
}

function checkSources(): { result: CheckResult; sources: SourceConfig[] } {
  try {
    const sources = loadSources();
    return { result: ok('Sources', `${sources.length} in config/sources.json`), sources };
  } catch (err) {
    return { result: fail('Sources', err instanceof Error ? err.message : String(err)), sources: [] };
  }
}

function checkEdge(settings: Settings): CheckResult {
  return existsSync(settings.edgePath)
    ? ok('Microsoft Edge', settings.edgePath)
    : fail('Microsoft Edge', 'not found. Install Edge, or set HOLOX_EDGE to the full path of msedge.exe');
}

async function checkPorts(settings: Settings): Promise<{ results: CheckResult[]; alreadyRunning: boolean }> {
  if (await holoxAnswering(settings.port)) {
    return { results: [ok('Port', `holox is already running on ${settings.port}`)], alreadyRunning: true };
  }
  const results: CheckResult[] = [];
  results.push(
    (await portInUse(settings.port, settings.host))
      ? fail('Port', `${settings.port} is taken by another program. Close it, or set HOLOX_PORT`)
      : ok('Port', `${settings.port} is free`),
  );
  if (await portInUse(settings.cdpPort, '127.0.0.1')) {
    results.push(
      (await devToolsAlive(settings.cdpPort))
        ? ok('Browser port', `a browser is already on ${settings.cdpPort}; holox will use it`)
        : fail('Browser port', `${settings.cdpPort} is taken by another program. Close it, or set HOLOX_CDP_PORT`),
    );
  }
  return { results, alreadyRunning: false };
}

/**
 * The network the phone will come in over. Public is the one that matters:
 * Windows blocks inbound connections on it whatever the firewall rule says
 * about Private, and it is what a network is classified as when nobody
 * answered the "allow this PC to be discoverable" question.
 */
async function checkNetwork(ip: string): Promise<CheckResult> {
  if (ip === '127.0.0.1') {
    return warn('Network', 'not connected to a network, so the phone cannot reach the TV');
  }
  if (process.platform !== 'win32') return ok('Network', ip);
  try {
    const out = await powershell(
      `$i = (Get-NetIPAddress -IPAddress ${psQuote(ip)} -ErrorAction Stop).InterfaceIndex; ` +
        `$p = Get-NetConnectionProfile -InterfaceIndex $i -ErrorAction Stop; ` +
        `"$($p.Name)|$($p.NetworkCategory)|$i"`,
    );
    const [name = '', category = '', index = ''] = out.split('|');
    if (category === 'Public') {
      return warn('Network', `"${name}" (${ip}) is set to Public, which blocks the phone`, {
        script: `Set-NetConnectionProfile -InterfaceIndex ${Number(index)} -NetworkCategory Private`,
        admin: true,
      });
    }
    return ok('Network', `"${name}" (${ip}), ${category}`);
  } catch {
    return ok('Network', `${ip} (could not read its Windows profile)`);
  }
}

export const FIREWALL_RULE = 'holox';

/**
 * Parse the rule dump produced below: one `Enabled|Direction|Action|Profile|Protocol|LocalPort`
 * line per rule named holox. Passes when any rule lets TCP on the port in
 * from a private network.
 */
export function firewallAllows(dump: string, port: number): boolean {
  return dump
    .split(/\r?\n/)
    .filter(Boolean)
    .some((line) => {
      const [enabled, direction, action, profile = '', protocol, localPort = ''] = line.split('|');
      const profileOk = /Any|Private/.test(profile);
      const portOk = localPort.split(/[\s,]+/).includes(String(port)) || localPort === 'Any';
      return enabled === 'True' && direction === 'Inbound' && action === 'Allow' && profileOk && protocol === 'TCP' && portOk;
    });
}

async function checkFirewall(port: number): Promise<CheckResult> {
  const fix: Fix = {
    script:
      `Get-NetFirewallRule -DisplayName ${psQuote(FIREWALL_RULE)} -ErrorAction SilentlyContinue | Remove-NetFirewallRule; ` +
      `New-NetFirewallRule -DisplayName ${psQuote(FIREWALL_RULE)} -Direction Inbound -Protocol TCP ` +
      `-LocalPort ${port} -Profile Private,Domain -Action Allow | Out-Null`,
    admin: true,
  };
  try {
    const dump = await powershell(
      `Get-NetFirewallRule -DisplayName ${psQuote(FIREWALL_RULE)} -ErrorAction SilentlyContinue | ForEach-Object { ` +
        `$f = $_ | Get-NetFirewallPortFilter; ` +
        `"$($_.Enabled)|$($_.Direction)|$($_.Action)|$($_.Profile)|$($f.Protocol)|$($f.LocalPort)" }; ` +
        // No matching rule leaves $? false, which would otherwise read as an error.
        'exit 0',
    );
    return firewallAllows(dump, port)
      ? ok('Firewall', `phones may connect on port ${port}`)
      : warn('Firewall', `no rule lets the phone in on port ${port}`, fix);
  } catch {
    return warn('Firewall', 'could not read the firewall rules', fix);
  }
}

/**
 * The AC and DC values of one powercfg setting, in seconds. The labels around
 * them are translated, so this goes by position: the current AC and DC values
 * are always the last two hex numbers printed.
 */
export function parsePowercfg(output: string): { ac: number; dc: number } | null {
  const values = output.match(/0x[0-9a-f]{8}/gi);
  if (!values || values.length < 2) return null;
  const [ac, dc] = values.slice(-2).map((hex) => Number.parseInt(hex, 16)) as [number, number];
  return { ac, dc };
}

const minutes = (seconds: number): string => `${Math.round(seconds / 60)} min`;

async function checkPower(): Promise<CheckResult[]> {
  const read = async (subgroup: string, setting: string) =>
    parsePowercfg(await powershell(`powercfg /query SCHEME_CURRENT ${subgroup} ${setting}`));
  try {
    const [sleep, hibernate, display] = await Promise.all([
      read('SUB_SLEEP', 'STANDBYIDLE'),
      read('SUB_SLEEP', 'HIBERNATEIDLE'),
      read('SUB_VIDEO', 'VIDEOIDLE'),
    ]);
    if (!sleep || !hibernate || !display) return [warn('Power', 'could not read the power plan')];

    const results: CheckResult[] = [];
    const naps = [
      sleep.ac > 0 ? `sleeps after ${minutes(sleep.ac)}` : '',
      hibernate.ac > 0 ? `hibernates after ${minutes(hibernate.ac)}` : '',
    ].filter(Boolean);
    results.push(
      naps.length
        ? warn('Sleep', `the laptop ${naps.join(' and ')} when plugged in`, {
            script: 'powercfg /change standby-timeout-ac 0; powercfg /change hibernate-timeout-ac 0',
            admin: false,
          })
        : ok('Sleep', 'never, when plugged in'),
    );
    // Remote input cannot wake a display Windows turned off; see the README.
    results.push(
      display.ac > 0
        ? warn('Display', `Windows turns the TV off after ${minutes(display.ac)}, and the remote cannot wake it`, {
            script: 'powercfg /change monitor-timeout-ac 0',
            admin: false,
          })
        : ok('Display', 'stays on, when plugged in'),
    );
    return results;
  } catch {
    return [warn('Power', 'could not read the power plan')];
  }
}

async function checkInternet(): Promise<CheckResult> {
  try {
    await Promise.race([
      lookup('www.msftconnecttest.com'),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000).unref()),
    ]);
    return ok('Internet', 'reachable');
  } catch {
    return warn('Internet', 'not reachable; online sources will not load');
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Sources served from this machine, such as Jellyfin, have to be running. */
async function checkLocalSources(sources: SourceConfig[]): Promise<CheckResult[]> {
  const local = sources.filter((s) => LOCAL_HOSTS.has(new URL(s.url).hostname));
  return Promise.all(
    local.map(async (source) => {
      try {
        await fetch(source.url, { signal: AbortSignal.timeout(3000) });
        return ok(source.name, `answering at ${source.url}`);
      } catch {
        return warn(source.name, `nothing is answering at ${source.url}. Is it installed and running?`);
      }
    }),
  );
}

export async function runPreflight(): Promise<Preflight> {
  const settings = loadSettings();
  const { result: sourcesResult, sources } = checkSources();
  const windows = process.platform === 'win32';
  const ip = lanAddress();

  const [ports, network, firewall, power, internet, local] = await Promise.all([
    checkPorts(settings),
    checkNetwork(ip),
    windows ? checkFirewall(settings.port) : Promise.resolve(null),
    windows ? checkPower() : Promise.resolve([]),
    checkInternet(),
    checkLocalSources(sources),
  ]);

  const results = [
    sourcesResult,
    checkEdge(settings),
    ...ports.results,
    network,
    ...(firewall ? [firewall] : []),
    internet,
    ...local,
    ...power,
  ];
  return { results, alreadyRunning: ports.alreadyRunning };
}

/**
 * Apply fixes in one go, so Windows asks for administrator rights at most once.
 * Resolves false when the user declined the elevation prompt.
 */
export async function applyFixes(fixes: Fix[]): Promise<boolean> {
  const plain = fixes.filter((f) => !f.admin).map((f) => f.script);
  const elevated = fixes.filter((f) => f.admin).map((f) => f.script);

  if (plain.length) await powershell(plain.join('; '));
  if (!elevated.length) return true;

  const encoded = Buffer.from(`$ErrorActionPreference = 'Stop'; ${elevated.join('; ')}`, 'utf16le').toString('base64');
  try {
    await powershell(
      `Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden ` +
        `-ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand','${encoded}'`,
      120_000,
    );
    return true;
  } catch {
    return false;
  }
}
