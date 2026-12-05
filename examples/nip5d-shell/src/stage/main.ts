/**
 * stage のエントリ。kehto の ShellBridge を作り、テスト用 napplet を読み込む。
 * 外側 shell とは同一オリジンなので `window.parent.__nip5dShell` を直接使う。
 */
import {
  createShellBridge,
  type NappletRevocation,
  originRegistry,
  resolveShellEnvironment,
} from '@kehto/shell';
import { SimplePool } from 'nostr-tools/pool';
import signerTestHtml from '../../napplets/signer-test/index.html?raw';
import type { NappletSource, ShellHostApi } from '../contract.js';
import { createStageAdapter } from './adapter.js';
import { computeLocalIdentity, type MountedNapplet, mountNapplet } from './napplet-loader.js';
import type { PoolLike } from './relay-pool.js';

function requireEl<T extends Element>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`missing element: ${selector}`);
  return el;
}

const ui = {
  load: requireEl<HTMLButtonElement>('#load-napplet'),
  unload: requireEl<HTMLButtonElement>('#unload-napplet'),
  status: requireEl<HTMLSpanElement>('#stage-status'),
  identity: requireEl<HTMLElement>('#napplet-identity'),
  container: requireEl<HTMLDivElement>('#napplet-container'),
};

function setStatus(text: string, error = false): void {
  ui.status.textContent = text;
  ui.status.className = error ? 'status err' : 'status';
}

/** 外側 shell の API を取る。別オリジンに埋め込まれた場合は SecurityError になるので undefined にする。 */
function findHost(): ShellHostApi | undefined {
  if (window.parent === window) return undefined;
  try {
    return window.parent.__nip5dShell;
  } catch {
    return undefined;
  }
}

const host = findHost();

if (!host) {
  setStatus('外側 shell（index.html）の中で開いてください。', true);
} else {
  const log = (line: string) => host.log(`[stage] ${line}`);
  const sources = new Map<string, NappletSource>();
  let current: MountedNapplet | null = null;
  let generation = 0;

  const removeFrame = (windowId: string) => {
    sources.delete(windowId);
    // 待ち中の確認を拒否で終わらせ、暗号化記録も捨てる。
    host.forgetNapplet(windowId);
    if (current?.windowId === windowId) {
      current.stopObserving();
      current.frame.remove();
      current = null;
      ui.identity.textContent = '-';
      ui.unload.disabled = true;
    }
  };

  const adapter = createStageAdapter({
    host,
    pool: new SimplePool() as unknown as PoolLike,
    resolveSource: (windowId) => sources.get(windowId),
    onRevoked: (revocation: NappletRevocation) => {
      log(`napplet ${revocation.windowId} を破棄（${revocation.reason}）`);
      // NIP-5D: 取り消された iframe は再利用せず取り除く。
      removeFrame(revocation.windowId);
    },
    log,
  });

  const bridge = createShellBridge(adapter);
  window.addEventListener('message', bridge.handleMessage);
  host.onIdentityChanged((pubkey) => {
    bridge.publishIdentityChanged(pubkey);
    log(`identity.changed を通知（${pubkey ? pubkey.slice(0, 12) : 'ログアウト'}）`);
  });

  const unload = () => {
    if (current) bridge.revokeNapplet(current.windowId);
  };

  const load = async () => {
    unload();
    const identity = await computeLocalIdentity(signerTestHtml, 'signer-test');
    generation += 1;
    const windowId = `signer-test:${generation}`;
    sources.set(windowId, { windowId, ...identity });
    try {
      current = mountNapplet({
        container: ui.container,
        html: signerTestHtml,
        identity,
        windowId,
        deps: {
          registry: originRegistry,
          observeFrame: (frame, id) => bridge.observeFrame(frame, id),
          resolveEnvironment: (originIdentity) => resolveShellEnvironment(adapter, originIdentity),
        },
      });
      ui.identity.textContent = `${identity.dTag} / ${identity.aggregateHash}`;
      ui.unload.disabled = false;
      setStatus(`読み込み済み（domains: ${current.domains.join(', ')}）`);
      log(`napplet を読み込み: ${identity.dTag} ${identity.aggregateHash.slice(0, 16)}…`);
    } catch (error) {
      sources.delete(windowId);
      setStatus(`読み込みに失敗: ${error instanceof Error ? error.message : String(error)}`, true);
    }
  };

  ui.load.addEventListener('click', () => void load());
  ui.unload.addEventListener('click', unload);
  ui.load.disabled = false;
  setStatus('準備完了');
}
