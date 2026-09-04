import { describe, expect, it } from 'vitest';
import {
  buildSearchUrl,
  canSearch,
  genericSearchScript,
  resolveAdapter,
} from '../src/browser/adapters/index.js';

describe('resolveAdapter', () => {
  it('falls back to generic for an unknown name', () => {
    expect(resolveAdapter('does-not-exist').id).toBe('generic');
  });

  it('falls back to generic when no adapter is configured', () => {
    expect(resolveAdapter(undefined).id).toBe('generic');
  });

  it('returns the named adapter', () => {
    expect(resolveAdapter('jellyfin').id).toBe('jellyfin');
  });
});

describe('canSearch', () => {
  it('is true for adapters with a search url', () => {
    expect(canSearch({ adapter: 'youtube' })).toBe(true);
  });

  it('is false for the generic adapter, which has no reliable search', () => {
    expect(canSearch({ adapter: undefined })).toBe(false);
  });
});

describe('buildSearchUrl', () => {
  it('substitutes the query, url encoded', () => {
    expect(buildSearchUrl('https://x.test/s?q={q}', 'https://x.test', 'the bear'))
      .toBe('https://x.test/s?q=the%20bear');
  });

  it('substitutes the source origin for {base}', () => {
    expect(buildSearchUrl('{base}/web/index.html#/search.html?query={q}', 'http://localhost:8096/', 'dune'))
      .toBe('http://localhost:8096/web/index.html#/search.html?query=dune');
  });

  it('encodes characters that would break the query string', () => {
    expect(buildSearchUrl('https://x.test/s?q={q}', 'https://x.test', 'a&b=c'))
      .toBe('https://x.test/s?q=a%26b%3Dc');
  });

  it('keeps accents intact through encoding', () => {
    expect(buildSearchUrl('https://x.test/s?q={q}', 'https://x.test', 'corazón'))
      .toBe('https://x.test/s?q=coraz%C3%B3n');
  });

  it('tolerates a source url that is not parseable', () => {
    expect(buildSearchUrl('{base}/s?q={q}', 'not a url///', 'x')).toBe('not a url/s?q=x');
  });
});

describe('genericSearchScript', () => {
  it('embeds the query as a json string literal so it cannot break out', () => {
    const payload = '"); alert(1); //';
    const script = genericSearchScript(payload);
    // The query may appear only in its escaped form.
    expect(script).toContain(JSON.stringify(payload));
    expect(script).not.toContain(`, ${payload}`);
  });
});
