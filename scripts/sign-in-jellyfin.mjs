/**
 * Signs the TV browser into Jellyfin once, so the Library tile opens straight
 * into the library instead of a login screen.
 *
 * Jellyfin keeps the session in the browser profile, and holox uses a dedicated
 * profile that persists, so this only needs running once — or again if that
 * profile is ever cleared.
 *
 * Requires holox to be running. Usage:
 *   node scripts/sign-in-jellyfin.mjs <username> <password>
 */
import CDP from 'chrome-remote-interface';

const CDP_PORT = Number(process.env.HOLOX_CDP_PORT ?? 9222);
const JELLYFIN = process.env.JELLYFIN_URL ?? 'http://localhost:8096';
const [username, password] = process.argv.slice(2);

if (!username || !password) {
  console.error('usage: node scripts/sign-in-jellyfin.mjs <username> <password>');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const target = await CDP.New({ port: CDP_PORT, url: `${JELLYFIN}/web/#/login` });
const client = await CDP({ port: CDP_PORT, target: target.id });
await client.Page.enable();
await client.Runtime.enable();
await client.Page.loadEventFired();
await sleep(4000);

/*
 * Driven through the real form rather than by writing Jellyfin's credential
 * blob into localStorage: the storage format is internal and changes between
 * versions, whereas the login form is stable. Values go in through the native
 * setter because the client ignores a plain assignment.
 */
const script = `(async () => {
  const setValue = (input, value) => {
    const setter = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(input), 'value',
    )?.set;
    input.focus();
    setter ? setter.call(input, value) : (input.value = value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };

  // A visible user card has to be dismissed before the manual form appears.
  const card = document.querySelector('.cardBox .cardContent, button.card');
  if (card && !document.querySelector('#txtManualName')) card.click();
  await new Promise((r) => setTimeout(r, 1200));

  const name = document.querySelector('#txtManualName, input[name="username"]');
  const pass = document.querySelector('#txtManualPassword, input[type="password"]');
  if (!name || !pass) return JSON.stringify({ ok: false, reason: 'login form not found' });

  setValue(name, ${JSON.stringify(username)});
  setValue(pass, ${JSON.stringify(password)});

  const form = name.closest('form');
  const button = form?.querySelector('button[type="submit"]')
    ?? document.querySelector('.btnManualLogin, button[type="submit"]');
  if (button) button.click();
  else if (form?.requestSubmit) form.requestSubmit();
  else return JSON.stringify({ ok: false, reason: 'no submit control' });

  return JSON.stringify({ ok: true });
})()`;

const submitted = await client.Runtime.evaluate({
  expression: script,
  awaitPromise: true,
  returnByValue: true,
  userGesture: true,
});
console.log('submit:', submitted.result.value);

await sleep(6000);

const result = await client.Runtime.evaluate({
  expression: `JSON.stringify({
    url: location.hash,
    signedIn: !location.hash.includes('login'),
  })`,
  returnByValue: true,
});
console.log('result:', result.result.value);

await client.close();
await CDP.Close({ port: CDP_PORT, id: target.id });

process.exit(JSON.parse(result.result.value).signedIn ? 0 : 1);
