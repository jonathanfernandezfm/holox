/**
 * Entry point for the packaged holox.exe.
 *
 * Checks the machine, offers to fix what Windows lets us fix, then starts
 * holox in this window. The window stays open as holox's log; closing it stops
 * holox and the TV browser with it.
 *
 *   holox.exe            check, ask before fixing, start
 *   holox.exe --fix      fix without asking (for a first run you trust)
 *   holox.exe --no-fix   never ask; what a start-at-log-on task should use
 *   holox.exe --check    check and exit, without starting
 */
import { createInterface } from 'node:readline/promises';
import { startHolox } from './app.js';
import { logger } from './logger.js';
import { applyFixes, runPreflight, type CheckResult, type Preflight } from './system/preflight.js';

const args = new Set(process.argv.slice(2));
const interactive = Boolean(process.stdin.isTTY) && !args.has('--no-fix');

const paint = (code: number) => (text: string) => `\x1b[${code}m${text}\x1b[0m`;
const green = paint(32);
const yellow = paint(33);
const red = paint(31);
const dim = paint(2);
const bold = paint(1);

const MARKS = { ok: green('  ok  '), warn: yellow(' warn '), fail: red(' FAIL ') };

function report(results: CheckResult[]): void {
  const width = Math.max(...results.map((r) => r.name.length));
  for (const r of results) {
    const fixable = r.fix && r.status !== 'ok' ? dim('  (can fix)') : '';
    console.log(`${MARKS[r.status]} ${r.name.padEnd(width)}  ${r.detail}${fixable}`);
  }
  console.log('');
}

async function ask(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(question)).trim().toLowerCase();
  rl.close();
  return answer === '' || answer.startsWith('y') || answer.startsWith('s');
}

/**
 * Double-clicked windows vanish on exit; keep one up long enough to read. Not
 * under --no-fix: a task started at log on has a console but nobody at it, and
 * waiting here would stop the task's restart rule from ever firing.
 */
async function holdWindow(): Promise<void> {
  if (!interactive) return;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  await rl.question(dim('Press Enter to close.'));
  rl.close();
}

async function check(): Promise<Preflight> {
  console.log(dim('Checking this machine...\n'));
  const preflight = await runPreflight();
  report(preflight.results);
  return preflight;
}

async function main(): Promise<number> {
  process.title = 'holox';
  console.log(`\n  ${bold('holox')}\n`);

  let preflight = await check();

  if (preflight.alreadyRunning) {
    console.log('holox is already running on this machine, so there is nothing to start.');
    await holdWindow();
    return 0;
  }

  const fixes = preflight.results.filter((r) => r.status !== 'ok' && r.fix).map((r) => r.fix!);
  if (fixes.length && !args.has('--check')) {
    const admin = fixes.some((f) => f.admin);
    const go =
      args.has('--fix') ||
      (interactive &&
        (await ask(
          `Fix ${fixes.length === 1 ? 'this' : `these ${fixes.length}`} now?` +
            `${admin ? ' Windows will ask for administrator permission.' : ''} [Y/n] `,
        )));
    if (go) {
      const applied = await applyFixes(fixes).catch(() => false);
      if (!applied) console.log(yellow('\nNot everything could be fixed; administrator permission was refused.'));
      console.log('');
      preflight = await check();
    }
  }

  const failures = preflight.results.filter((r) => r.status === 'fail');
  if (failures.length) {
    console.log(red(`holox cannot start until ${failures.length === 1 ? 'that is' : 'those are'} sorted out.`));
    await holdWindow();
    return 1;
  }
  if (args.has('--check')) return 0;

  const warnings = preflight.results.filter((r) => r.status === 'warn').length;
  console.log(
    warnings
      ? yellow(`Starting with ${warnings} warning${warnings === 1 ? '' : 's'}. Close this window to stop holox.\n`)
      : green('All good. Starting. Close this window to stop holox.\n'),
  );

  await startHolox();
  return -1;
}

main()
  .then((code) => {
    if (code >= 0) process.exit(code);
  })
  .catch(async (err: unknown) => {
    logger('holox').error('failed to start', err);
    await holdWindow();
    process.exit(1);
  });
