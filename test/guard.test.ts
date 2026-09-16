import { describe, expect, it } from 'vitest';
import { hostOf, isSameSite, judgeTarget, siteOf } from '../src/browser/guard.js';

const owner = (owned: string[], isOpening = false) => ({
  ownsTarget: (id: string) => owned.includes(id),
  isOpening,
});

const page = (targetId: string, url = 'https://ads.example/win') => ({ targetId, type: 'page', url });

describe('judgeTarget', () => {
  it('closes a page holox did not open', () => {
    expect(judgeTarget(page('popup'), owner(['home']), new Set())).toBe('close');
  });

  it('closes a pop-up that starts blank', () => {
    expect(judgeTarget(page('popup', ''), owner([]), new Set())).toBe('close');
    expect(judgeTarget(page('popup', 'about:blank'), owner([]), new Set())).toBe('close');
  });

  it('keeps its own tabs', () => {
    expect(judgeTarget(page('netflix'), owner(['netflix']), new Set())).toBe('keep');
  });

  it('waits instead of closing while holox is opening a tab it has not claimed yet', () => {
    expect(judgeTarget(page('new'), owner([], true), new Set())).toBe('wait');
  });

  it('leaves tabs that were open before it started', () => {
    expect(judgeTarget(page('mine'), owner([]), new Set(['mine']))).toBe('keep');
  });

  it('leaves a page the site is prerendering inside its own tab', () => {
    expect(judgeTarget({ ...page('pre'), subtype: 'prerender' }, owner([]), new Set())).toBe('keep');
  });

  it('ignores targets that are not tabs', () => {
    expect(judgeTarget({ targetId: 'w', type: 'service_worker', url: 'https://x.example/sw.js' }, owner([]), new Set())).toBe('keep');
    expect(judgeTarget({ targetId: 'f', type: 'iframe', url: 'https://x.example/' }, owner([]), new Set())).toBe('keep');
  });

  it("ignores the browser's own pages", () => {
    expect(judgeTarget(page('ext', 'chrome-extension://abc/background.html'), owner([]), new Set())).toBe('keep');
    expect(judgeTarget(page('settings', 'edge://settings'), owner([]), new Set())).toBe('keep');
  });
});

describe('siteOf', () => {
  it('drops subdomains', () => {
    expect(siteOf('www.cinehd.vc')).toBe('cinehd.vc');
    expect(siteOf('player.cdn.cinehd.vc')).toBe('cinehd.vc');
  });

  it('keeps the extra label of a two-part suffix', () => {
    expect(siteOf('www.bbc.co.uk')).toBe('bbc.co.uk');
  });

  it('leaves IP addresses and single labels whole', () => {
    expect(siteOf('192.168.1.10')).toBe('192.168.1.10');
    expect(siteOf('localhost')).toBe('localhost');
  });
});

describe('isSameSite', () => {
  it('allows the same site on any subdomain', () => {
    expect(isSameSite('https://cinehd.vc/movie/1', 'https://cinehd.vc/home')).toBe(true);
    expect(isSameSite('https://www.cinehd.vc/', 'https://cinehd.vc/home')).toBe(true);
  });

  it('refuses another site', () => {
    expect(isSameSite('https://win-a-prize.example/', 'https://cinehd.vc/home')).toBe(false);
  });

  it('treats a different port on the same host as the same site', () => {
    expect(isSameSite('http://localhost:9000/', 'http://localhost:8096')).toBe(true);
  });

  it('does not stop navigations that go nowhere on the network', () => {
    expect(isSameSite('about:blank', 'https://cinehd.vc/')).toBe(true);
    expect(isSameSite('blob:https://cinehd.vc/1234', 'https://cinehd.vc/')).toBe(true);
  });

  it('refuses what it cannot parse', () => {
    expect(isSameSite('not a url', 'https://cinehd.vc/')).toBe(false);
  });
});

describe('hostOf', () => {
  it('returns the hostname, or nothing for a blank page', () => {
    expect(hostOf('https://ads.example/x?y=1')).toBe('ads.example');
    expect(hostOf('about:blank')).toBe('');
    expect(hostOf('')).toBe('');
  });
});
