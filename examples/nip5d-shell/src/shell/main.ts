/**
 * 外側 shell のエントリ。nosskey の署名 iframe に接続してログインし、
 * stage（同一オリジンの iframe）向けに `window.__nip5dShell` を公開する。
 */
import { NosskeyIframeClient } from 'nosskey-iframe';
import type { SignedEvent } from '../contract.js';
import { createConfirmDialog } from './confirm-dialog.js';
import { createShellHost } from './host.js';
import type { BaseSigner } from './signer.js';

function requireEl<T extends Element>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`missing element: ${selector}`);
  return el;
}

const ui = {
  iframeUrl: requireEl<HTMLInputElement>('#iframe-url'),
  connect: requireEl<HTMLButtonElement>('#connect'),
  disconnect: requireEl<HTMLButtonElement>('#disconnect'),
  status: requireEl<HTMLSpanElement>('#status'),
  pubkey: requireEl<HTMLElement>('#pubkey'),
  fallbackRelays: requireEl<HTMLInputElement>('#fallback-relays'),
  relaysOutput: requireEl<HTMLPreElement>('#relays-output'),
  decryptPeer: requireEl<HTMLInputElement>('#decrypt-peer'),
  decryptScheme: requireEl<HTMLSelectElement>('#decrypt-scheme'),
  decryptCiphertext: requireEl<HTMLTextAreaElement>('#decrypt-ciphertext'),
  decrypt: requireEl<HTMLButtonElement>('#decrypt'),
  decryptOutput: requireEl<HTMLPreElement>('#decrypt-output'),
  log: requireEl<HTMLPreElement>('#log'),
  modal: requireEl<HTMLDivElement>('#iframe-modal'),
  modalCard: requireEl<HTMLDivElement>('#iframe-modal .iframe-modal__card'),
};

/** ログに残す最大行数。napplet のメッセージで際限なく伸びないようにする。 */
const MAX_LOG_LINES = 300;
const logLines: string[] = [];

function log(line: string): void {
  const ts = new Date().toISOString().slice(11, 23);
  logLines.push(`[${ts}] ${line}`);
  if (logLines.length > MAX_LOG_LINES) logLines.splice(0, logLines.length - MAX_LOG_LINES);
  ui.log.textContent = `${logLines.join('\n')}\n`;
  ui.log.scrollTop = ui.log.scrollHeight;
}

function setStatus(text: string, variant: '' | 'ok' | 'err' = ''): void {
  ui.status.textContent = text;
  ui.status.className = variant ? `status ${variant}` : 'status';
}

const confirmDialog = createConfirmDialog({
  dialog: requireEl<HTMLDialogElement>('#confirm-dialog'),
  title: requireEl<HTMLElement>('#confirm-title'),
  napplet: requireEl<HTMLElement>('#confirm-napplet'),
  details: requireEl<HTMLPreElement>('#confirm-details'),
  allow: requireEl<HTMLButtonElement>('#confirm-allow'),
  deny: requireEl<HTMLButtonElement>('#confirm-deny'),
});

const host = createShellHost({
  confirm: async (request) => {
    log(`確認: kind ${request.event.kind} from ${request.source.dTag}`);
    const answer = await confirmDialog.confirm(request);
    log(`確認結果: ${answer ? '許可' : '拒否'}`);
    return answer;
  },
  log,
  getFallbackRelays: () =>
    ui.fallbackRelays.value
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  onForgetNapplet: (windowId) => confirmDialog.cancelWindow(windowId),
});

// stage（同一オリジン）から参照される。napplet（opaque origin）からは参照できない。
// 同一オリジンの文書なら誰でも呼べるため、このオリジンに他のページを置かない前提（README 参照）。
window.__nip5dShell = Object.freeze(host.api);

let client: NosskeyIframeClient | null = null;

// nosskey の同意ダイアログが必要なときだけ iframe を前面に出す。
window.addEventListener('message', (event) => {
  if (!client || event.source !== client.iframe.contentWindow) return;
  const data = event.data as { type?: unknown; visible?: unknown } | null;
  if (data && typeof data === 'object' && data.type === 'nosskey:visibility') {
    ui.modal.setAttribute('aria-hidden', data.visible ? 'false' : 'true');
  }
});

/** 署名した暗号化イベントを復号ツールに流し込むため、BaseSigner を包む。 */
function recordEncrypted(base: NosskeyIframeClient): BaseSigner {
  const lastPlainByCipher = new Map<string, { scheme: 'nip44' | 'nip04'; peer: string }>();
  const wrapEncrypt =
    (scheme: 'nip44' | 'nip04') =>
    async (peer: string, plaintext: string): Promise<string> => {
      const ciphertext = await base[scheme].encrypt(peer, plaintext);
      lastPlainByCipher.set(ciphertext, { scheme, peer });
      // 署名されずに残った記録が溜まらないよう、古いものから捨てる。
      while (lastPlainByCipher.size > 16) {
        const oldest = lastPlainByCipher.keys().next().value;
        if (oldest === undefined) break;
        lastPlainByCipher.delete(oldest);
      }
      return ciphertext;
    };
  return {
    async signEvent(event) {
      const signed = await base.signEvent(event);
      const meta = lastPlainByCipher.get(signed.content);
      if (meta) {
        lastPlainByCipher.delete(signed.content);
        ui.decryptPeer.value = meta.peer;
        ui.decryptScheme.value = meta.scheme;
        ui.decryptCiphertext.value = signed.content;
      }
      log(`署名: kind ${signed.kind} id ${(signed as SignedEvent).id}`);
      return signed;
    },
    nip44: { encrypt: wrapEncrypt('nip44') },
    nip04: { encrypt: wrapEncrypt('nip04') },
  };
}

/** index.html の CSP（frame-src）で許可している埋め込み先だけを受け付ける。 */
function isAllowedIframeUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.origin === 'https://nosskey.app' ||
      (url.protocol === 'http:' && url.hostname === 'localhost')
    );
  } catch {
    return false;
  }
}

async function connect(): Promise<void> {
  const iframeUrl = ui.iframeUrl.value.trim();
  if (!isAllowedIframeUrl(iframeUrl)) {
    log(`この URL は埋め込めません（CSP の frame-src 外）: ${iframeUrl}`);
    return;
  }
  ui.connect.disabled = true;
  setStatus('接続中…');
  log(`署名 iframe を読み込み: ${iframeUrl}`);
  const next = new NosskeyIframeClient({ iframeUrl });
  client = next;
  ui.modalCard.appendChild(next.iframe);
  try {
    await next.ready();
    const pubkey = await next.getPublicKey();
    const relays = await next.getRelays();
    if (client !== next) return;
    host.login(recordEncrypted(next), pubkey, relays);
    ui.pubkey.textContent = pubkey;
    ui.relaysOutput.textContent = JSON.stringify(relays, null, 2);
    ui.disconnect.disabled = false;
    ui.decrypt.disabled = false;
    setStatus('ログイン済み', 'ok');
    log(`ログイン: ${pubkey}`);
    log(`write リレー: ${host.api.getWriteRelays().join(', ') || '(なし)'}`);
  } catch (error) {
    log(`接続に失敗: ${error instanceof Error ? error.message : String(error)}`);
    if (client === next) disconnect();
    setStatus('接続失敗', 'err');
  }
}

function disconnect(): void {
  client?.destroy();
  client = null;
  host.logout();
  ui.modal.setAttribute('aria-hidden', 'true');
  ui.pubkey.textContent = '-';
  ui.relaysOutput.textContent = '未取得';
  ui.connect.disabled = false;
  ui.disconnect.disabled = true;
  ui.decrypt.disabled = true;
  setStatus('未接続');
  log('切断しました。');
}

async function decrypt(): Promise<void> {
  if (!client) return;
  const scheme = ui.decryptScheme.value === 'nip04' ? 'nip04' : 'nip44';
  try {
    const current = client;
    // napplet の要求と同じキューを通し、確認ダイアログと nosskey の同意を重ねない。
    const peer = ui.decryptPeer.value.trim();
    const ciphertext = ui.decryptCiphertext.value.trim();
    const plaintext = await host.runExclusive(() => current[scheme].decrypt(peer, ciphertext));
    ui.decryptOutput.textContent = plaintext;
    log(`復号できました（${scheme}）。`);
  } catch (error) {
    ui.decryptOutput.textContent = `復号に失敗: ${error instanceof Error ? error.message : String(error)}`;
  }
}

ui.connect.addEventListener('click', () => void connect());
ui.disconnect.addEventListener('click', disconnect);
ui.decrypt.addEventListener('click', () => void decrypt());
log('shell を起動しました。stage は同一オリジンの iframe として読み込まれます。');
