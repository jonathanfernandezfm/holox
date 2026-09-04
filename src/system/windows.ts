/**
 * Windows-specific controls: system volume and turning the TV's picture off.
 *
 * Volume is step-based with no readback, exactly like a real TV remote. Reading
 * the current level would need a native audio module; stepping needs nothing,
 * and nobody looks at a volume number anyway.
 *
 * One long-lived PowerShell process handles all of this. Spawning powershell.exe
 * per keypress costs roughly 300ms, which is very obvious when holding volume-up.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { logger } from '../logger.js';

const log = logger('windows');

/** Virtual key codes understood by WScript.Shell.SendKeys. */
const VK_VOLUME_MUTE = 173;
const VK_VOLUME_DOWN = 174;
const VK_VOLUME_UP = 175;

const PRELUDE = `
$ErrorActionPreference = 'SilentlyContinue'
$shell = New-Object -ComObject WScript.Shell
Add-Type -Name Native -Namespace Holox -MemberDefinition @'
[DllImport("user32.dll")]
public static extern int SendMessage(int hWnd, int hMsg, int wParam, int lParam);
'@
function Send-Vk($code) { $shell.SendKeys([char]$code) }
function Set-DisplayOff { [Holox.Native]::SendMessage(-1, 0x0112, 0xF170, 2) | Out-Null }
`;

export class WindowsControls {
  private shell: ChildProcess | null = null;
  private readonly enabled = process.platform === 'win32';

  start(): void {
    if (!this.enabled) {
      log.info('not on Windows; volume and display control disabled');
      return;
    }
    this.spawnShell();
  }

  private spawnShell(): void {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'],
      { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true },
    );
    child.on('error', (err) => log.error('powershell failed to start', err));
    child.on('exit', (code) => {
      this.shell = null;
      log.warn(`powershell exited (code=${code})`);
    });
    child.stderr?.on('data', (chunk: Buffer) => log.debug(`powershell: ${chunk.toString().trim()}`));
    child.stdin?.write(`${PRELUDE}\n`);
    this.shell = child;
    log.info('system control host ready');
  }

  private send(command: string): void {
    if (!this.enabled) return;
    if (!this.shell) this.spawnShell();
    this.shell?.stdin?.write(`${command}\n`);
  }

  volumeUp(): void {
    this.send(`Send-Vk ${VK_VOLUME_UP}`);
  }

  volumeDown(): void {
    this.send(`Send-Vk ${VK_VOLUME_DOWN}`);
  }

  volumeMute(): void {
    this.send(`Send-Vk ${VK_VOLUME_MUTE}`);
  }

  /** Blanks the TV without sleeping the machine. It wakes on the next input. */
  displayOff(): void {
    this.send('Set-DisplayOff');
  }

  stop(): void {
    this.shell?.stdin?.end();
    this.shell?.kill();
    this.shell = null;
  }
}
