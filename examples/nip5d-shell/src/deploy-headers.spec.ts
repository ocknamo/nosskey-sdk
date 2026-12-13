/**
 * 本番（Cloudflare Pages）用の public/_headers を検査する。
 *
 * dev では _headers が効かないため、ヘッダーの書き損じはブラウザでの通し確認でも
 * 見つからない。外側 shell と stage の役割に沿った値になっているかをここで確かめる。
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(`${root}${path}`, 'utf8');

type Rules = Map<string, Map<string, string>>;

/** Cloudflare Pages の _headers を「パス → ヘッダー名（小文字）→ 値」に読む。 */
function parseHeaders(text: string): Rules {
  const rules: Rules = new Map();
  let current: Map<string, string> | undefined;
  for (const raw of text.split('\n')) {
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      const path = raw.trim();
      if (rules.has(path)) throw new Error(`duplicate rule: ${path}`);
      current = new Map();
      rules.set(path, current);
      continue;
    }
    if (!current) throw new Error(`header outside a rule: ${raw}`);
    const index = raw.indexOf(':');
    if (index < 0) throw new Error(`malformed header line: ${raw}`);
    current.set(raw.slice(0, index).trim().toLowerCase(), raw.slice(index + 1).trim());
  }
  return rules;
}

/** CSP を「ディレクティブ → ソースの並び」に読む。 */
function parseCsp(value: string | undefined): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  for (const part of (value ?? '').split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) directives.set(name, sources);
  }
  return directives;
}

/** HTML の `<meta http-equiv="Content-Security-Policy">` の content を読む。 */
function metaCsp(html: string): string | undefined {
  const meta = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/i);
  return meta?.[1];
}

/** 指定パスのルールを取る（無ければテストを失敗させる）。 */
function rule(rules: Rules, path: string): Map<string, string> {
  const found = rules.get(path);
  if (!found) throw new Error(`missing rule: ${path}`);
  return found;
}

const rules = parseHeaders(read('public/_headers'));

describe('public/_headers', () => {
  it('does not put a CSP or frame option on /* (Cloudflare would merge it into every page)', () => {
    const all = rule(rules, '/*');
    expect(all.has('content-security-policy')).toBe(false);
    expect(all.has('x-frame-options')).toBe(false);
  });

  it('serves the same headers for the pretty and the .html path of each document', () => {
    expect(rule(rules, '/index.html')).toEqual(rule(rules, '/'));
    expect(rule(rules, '/stage.html')).toEqual(rule(rules, '/stage'));
  });

  describe('outer shell (/)', () => {
    const shell = rule(rules, '/');
    const csp = parseCsp(shell.get('content-security-policy'));

    it('cannot be framed by any page', () => {
      expect(csp.get('frame-ancestors')).toEqual(["'none'"]);
      expect(shell.get('x-frame-options')).toBe('DENY');
    });

    it('allows the same frames as the meta CSP in index.html', () => {
      const meta = parseCsp(metaCsp(read('index.html')));
      expect(csp.get('frame-src')).toEqual(meta.get('frame-src'));
    });

    it('only runs its own scripts', () => {
      expect(csp.get('script-src')).toEqual(["'self'"]);
      expect(csp.get('object-src')).toEqual(["'none'"]);
    });
  });

  describe('stage (/stage)', () => {
    const stage = rule(rules, '/stage');
    const csp = parseCsp(stage.get('content-security-policy'));

    it('can be framed only by the outer shell on the same origin', () => {
      expect(csp.get('frame-ancestors')).toEqual(["'self'"]);
      expect(stage.get('x-frame-options')).toBe('SAMEORIGIN');
    });

    it("keeps frame-src 'none', as stage.html does in its meta CSP", () => {
      expect(csp.get('frame-src')).toEqual(["'none'"]);
      expect(parseCsp(metaCsp(read('stage.html'))).get('frame-src')).toEqual(["'none'"]);
    });

    // napplet の srcdoc は stage の CSP を継承する。script-src や connect-src などを足すと、
    // napplet（と stage 自身の relay 接続）が壊れるので、ディレクティブは許可リストで固定する。
    it('sets only directives that napplet srcdoc documents can safely inherit', () => {
      expect([...csp.keys()].sort()).toEqual(
        ['base-uri', 'form-action', 'frame-ancestors', 'frame-src', 'object-src'].sort()
      );
    });
  });
});

describe('public/404.html', () => {
  it('exists, so that Cloudflare Pages does not serve the shell for unknown paths', () => {
    expect(existsSync(`${root}public/404.html`)).toBe(true);
    expect(read('public/404.html')).not.toMatch(/<script/i);
  });
});
