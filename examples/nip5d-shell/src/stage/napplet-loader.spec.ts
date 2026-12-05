// @vitest-environment happy-dom
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeLocalIdentity,
  type MountDeps,
  mountNapplet,
  readNappletId,
} from './napplet-loader.js';

const HTML = `<!doctype html><html><head><meta name="napplet-id" content="my-napplet"></head>
<body><script>window.napplet.identity.getPublicKey()</script></body></html>`;

describe('readNappletId', () => {
  it('reads the napplet-id meta in either attribute order', () => {
    expect(readNappletId(HTML)).toBe('my-napplet');
    expect(readNappletId('<meta content="other" name="napplet-id">')).toBe('other');
  });

  it('ignores a missing or malformed id', () => {
    expect(readNappletId('<html></html>')).toBeUndefined();
    expect(readNappletId('<meta name="napplet-id" content="has spaces">')).toBeUndefined();
  });
});

describe('computeLocalIdentity', () => {
  it('derives the hash from the exact bytes', async () => {
    const expected = createHash('sha256').update(HTML, 'utf8').digest('hex');
    await expect(computeLocalIdentity(HTML, 'fallback')).resolves.toEqual({
      dTag: 'my-napplet',
      aggregateHash: expected,
    });
  });

  it('changes identity when a single byte changes, and falls back to local-<name>', async () => {
    const a = await computeLocalIdentity('<p>a</p>', 'demo');
    const b = await computeLocalIdentity('<p>b</p>', 'demo');
    expect(a.dTag).toBe('local-demo');
    expect(a.aggregateHash).not.toBe(b.aggregateHash);
  });
});

describe('mountNapplet', () => {
  const identity = { dTag: 'my-napplet', aggregateHash: 'a'.repeat(64) };
  // happy-dom は iframe の読み込みを行わず contentWindow が null になるため、テストでは差し替える。
  const fakeWindow = { name: 'napplet-window' } as unknown as Window;
  const stubContentWindow = (value: Window | null) =>
    vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockReturnValue(value);
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function deps(order: string[]): MountDeps {
    return {
      registry: {
        register: vi.fn(() => {
          order.push('register');
        }),
        setEnvironment: vi.fn(() => {
          order.push('setEnvironment');
        }),
      },
      observeFrame: vi.fn((frame: HTMLIFrameElement) => {
        // srcdoc は observeFrame の後に代入されなければならない。
        order.push(frame.getAttribute('srcdoc') ? 'observe-after-srcdoc' : 'observe');
        return () => order.push('stop');
      }),
      resolveEnvironment: vi.fn(() =>
        Object.freeze({
          capabilities: Object.freeze({ domains: Object.freeze(['shell', 'relay', 'identity']) }),
          services: Object.freeze([]),
        })
      ),
      hasFramePolicy: () => true,
    };
  }

  it('creates an opaque-origin sandboxed frame with CSP first in srcdoc', () => {
    document.body.innerHTML = '<div id="c"></div>';
    const container = document.getElementById('c') as HTMLElement;
    stubContentWindow(fakeWindow);
    const order: string[] = [];
    const d = deps(order);
    const mounted = mountNapplet({ container, html: HTML, identity, windowId: 'w:1', deps: d });

    expect(mounted.frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(mounted.frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(mounted.frame.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(container.contains(mounted.frame)).toBe(true);
    expect(mounted.domains).toEqual(['shell', 'relay', 'identity']);

    const srcdoc = mounted.frame.getAttribute('srcdoc') ?? '';
    const cspIndex = srcdoc.indexOf('Content-Security-Policy');
    expect(cspIndex).toBeGreaterThan(-1);
    expect(cspIndex).toBeLessThan(srcdoc.indexOf('<script'));
    expect(srcdoc).toContain("connect-src 'none'");
    expect(srcdoc).toContain('window.napplet.identity.getPublicKey()');

    expect(d.registry.register).toHaveBeenCalledWith(
      fakeWindow,
      'w:1',
      expect.objectContaining({ dTag: 'my-napplet', aggregateHash: identity.aggregateHash })
    );
    expect(order).toEqual(['register', 'setEnvironment', 'observe']);
  });

  it('refuses to load when the stage document has no frame-src lock', () => {
    document.body.innerHTML = '<div id="c"></div>';
    const container = document.getElementById('c') as HTMLElement;
    const d = { ...deps([]), hasFramePolicy: () => false };
    expect(() =>
      mountNapplet({ container, html: HTML, identity, windowId: 'w:2', deps: d })
    ).toThrow(/frame-src/);
    expect(container.querySelector('iframe')).toBeNull();
    expect(d.registry.register).not.toHaveBeenCalled();
  });

  it('removes the frame and registers nothing when it has no content window', () => {
    document.body.innerHTML = '<div id="c"></div>';
    const container = document.getElementById('c') as HTMLElement;
    stubContentWindow(null);
    const d = deps([]);
    expect(() =>
      mountNapplet({ container, html: HTML, identity, windowId: 'w:3', deps: d })
    ).toThrow(/content window/);
    expect(container.querySelector('iframe')).toBeNull();
    expect(d.registry.register).not.toHaveBeenCalled();
  });
});
