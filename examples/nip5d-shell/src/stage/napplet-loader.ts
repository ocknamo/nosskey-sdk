/**
 * ローカルの 1 ファイル napplet を NIP-5D の作法で iframe に載せる。
 *
 * - identity はバイト列から計算する（dTag は `<meta name="napplet-id">`、
 *   aggregateHash は sha256）。ホストから受け取った値は使わない。
 * - iframe は `sandbox="allow-scripts"`（allow-same-origin なし = opaque origin）。
 * - 順序：DOM に追加 → originRegistry.register → observeFrame → srcdoc 代入。
 *   srcdoc は prepareNappletSrcdoc で CSP（先頭）と window.napplet の prelude を注入したもの。
 * - 公開済み napplet（マニフェスト署名や Blossom の検証）はこの PoC の対象外。
 */
import {
  denyNappletControllerAccess,
  denyNappletReferrer,
  hasNappletFramePolicy,
  type OriginIdentity,
  type OriginRegistry,
  prepareNappletSrcdoc,
  type ShellEnvironment,
} from '@kehto/shell';

export interface LocalNappletIdentity {
  dTag: string;
  aggregateHash: string;
}

const NAPPLET_ID_META = /<meta\s+[^>]*name=["']napplet-id["'][^>]*>/i;
const CONTENT_ATTR = /content=["']([^"']*)["']/i;
const DTAG_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

/** `<meta name="napplet-id" content="…">` を読む（無い・不正なら undefined）。 */
export function readNappletId(html: string): string | undefined {
  const meta = html.match(NAPPLET_ID_META)?.[0];
  const value = meta?.match(CONTENT_ATTR)?.[1]?.trim();
  return value && DTAG_PATTERN.test(value) ? value : undefined;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** バイト列から napplet の identity を計算する。 */
export async function computeLocalIdentity(
  html: string,
  fallbackName: string
): Promise<LocalNappletIdentity> {
  const aggregateHash = await sha256Hex(new TextEncoder().encode(html));
  return { dTag: readNappletId(html) ?? `local-${fallbackName}`, aggregateHash };
}

/** マウントに必要な kehto 側の部品（テストで差し替えられるよう注入する）。 */
export interface MountDeps {
  registry: Pick<OriginRegistry, 'register' | 'setEnvironment'>;
  observeFrame(frame: HTMLIFrameElement, windowId: string): () => void;
  resolveEnvironment(identity: OriginIdentity): ShellEnvironment;
  prepareSrcdoc?: typeof prepareNappletSrcdoc;
  hasFramePolicy?: typeof hasNappletFramePolicy;
}

export interface MountedNapplet {
  windowId: string;
  identity: LocalNappletIdentity;
  frame: HTMLIFrameElement;
  domains: readonly string[];
  stopObserving(): void;
}

export interface MountOptions {
  container: HTMLElement;
  html: string;
  identity: LocalNappletIdentity;
  windowId: string;
  deps: MountDeps;
}

export function mountNapplet(options: MountOptions): MountedNapplet {
  const { container, html, identity, windowId, deps } = options;
  const prepare = deps.prepareSrcdoc ?? prepareNappletSrcdoc;
  const hasFramePolicy = deps.hasFramePolicy ?? hasNappletFramePolicy;

  if (!hasFramePolicy(container.ownerDocument)) {
    throw new Error(
      `the stage document has no "frame-src 'none'" CSP; refusing to load a napplet whose frame could navigate away`
    );
  }

  const frame = container.ownerDocument.createElement('iframe');
  // allow-same-origin を付けない：napplet は opaque origin で動き、親や他の文書に触れない。
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.title = `napplet ${identity.dTag}`;
  denyNappletControllerAccess(frame);
  denyNappletReferrer(frame);
  container.append(frame);

  const win = frame.contentWindow;
  if (!win) {
    frame.remove();
    throw new Error('napplet frame has no content window');
  }

  const originIdentity: OriginIdentity = Object.freeze({
    dTag: identity.dTag,
    aggregateHash: identity.aggregateHash,
    permissionPrincipal: {
      kind: 'development' as const,
      target: `local-file:${encodeURIComponent(identity.dTag)}`,
      artifactHash: identity.aggregateHash,
    },
  });
  const environment = deps.resolveEnvironment(originIdentity);
  deps.registry.register(win, windowId, originIdentity);
  deps.registry.setEnvironment(win, environment);
  const stopObserving = deps.observeFrame(frame, windowId);
  frame.srcdoc = prepare(html, { domains: environment.capabilities.domains });

  return {
    windowId,
    identity,
    frame,
    domains: environment.capabilities.domains,
    stopObserving,
  };
}
