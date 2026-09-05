import { describe, expect, it } from 'vitest';
import {
  SKIN_MARKER,
  loadSkin,
  paletteFrom,
  skinInjectionScript,
  splitImports,
} from '../src/browser/skins.js';

const TOKENS = `
/* a comment */
@import url('https://fonts.example/css2?family=Thing');

:root {
  --ink: #07080c;
  --ember: #ffb26b;
}

html, body {
  background: var(--ink);
}

.grain { opacity: 0.35; }
`;

describe('paletteFrom', () => {
  it('keeps the font import so the skin gets the shell typefaces', () => {
    expect(paletteFrom(TOKENS)).toContain("@import url('https://fonts.example/css2?family=Thing');");
  });

  it('keeps the token block, so colours are not duplicated in the skin', () => {
    const palette = paletteFrom(TOKENS);
    expect(palette).toContain('--ink: #07080c');
    expect(palette).toContain('--ember: #ffb26b');
  });

  it('leaves behind rules meant for holox pages, which would fight the site', () => {
    const palette = paletteFrom(TOKENS);
    expect(palette).not.toContain('.grain');
    expect(palette).not.toContain('html, body');
  });

  it('puts the import first, since @import is ignored after any rule', () => {
    const palette = paletteFrom(TOKENS);
    expect(palette.indexOf('@import')).toBeLessThan(palette.indexOf(':root'));
  });

  it('survives a token sheet with no import', () => {
    expect(paletteFrom(':root { --ink: #000; }')).toContain('--ink: #000');
  });
});

describe('splitImports', () => {
  it('lifts font imports out, since a constructed sheet discards them', () => {
    const { fonts, rules } = splitImports(`@import url('https://f/x.css');\n.a { top: 0 }`);
    expect(fonts).toEqual(['https://f/x.css']);
    expect(rules).toBe('.a { top: 0 }');
  });

  it('handles unquoted and double-quoted urls', () => {
    expect(splitImports('@import url(https://f/a.css);').fonts).toEqual(['https://f/a.css']);
    expect(splitImports('@import url("https://f/b.css");').fonts).toEqual(['https://f/b.css']);
  });

  it('leaves a sheet with no imports alone', () => {
    expect(splitImports('.a { top: 0 }')).toEqual({ fonts: [], rules: '.a { top: 0 }' });
  });
});

describe('skinInjectionScript', () => {
  it('embeds the stylesheet safely, including quotes and newlines', () => {
    const script = skinInjectionScript('.card::after { content: "x"; }\n.b { top: 0 }');
    expect(script).toContain(JSON.stringify('.card::after { content: "x"; }\n.b { top: 0 }'));
  });

  it('adopts the sheet, which is what orders it after the site\'s own styles', () => {
    expect(skinInjectionScript('a{}')).toContain('adoptedStyleSheets');
  });

  it('marks the document so the shot harness can tell a skinned page apart', () => {
    expect(skinInjectionScript('a{}')).toContain(SKIN_MARKER);
  });

  it('passes fonts separately from rules', () => {
    const script = skinInjectionScript(`@import url('https://f/x.css');\n.a { top: 0 }`);
    expect(script).toContain('["https://f/x.css"]');
    expect(script).not.toContain('@import');
  });
});

describe('loadSkin', () => {
  it('returns null for a source with no skin file', async () => {
    expect(await loadSkin('no-such-source')).toBeNull();
  });

  it('refuses ids that could escape the skins directory', async () => {
    expect(await loadSkin('../../config/sources')).toBeNull();
    expect(await loadSkin('..')).toBeNull();
  });

  it('ignores the reserved launcher and cast tabs', async () => {
    expect(await loadSkin('__home')).toBeNull();
    expect(await loadSkin('__cast')).toBeNull();
  });

  it('loads the jellyfin skin with the shared palette prepended', async () => {
    const css = await loadSkin('jellyfin');
    expect(css).toBeTypeOf('string');
    expect(css).toContain('--ember');
    expect(css!.indexOf('--ember')).toBeLessThan(css!.indexOf('.cardBox'));
  });
});
