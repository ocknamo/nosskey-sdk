/**
 * shell 独自の確認ダイアログ。どの napplet（dTag と artifact ハッシュ）が
 * 何に署名させようとしているかを、イベント全体（kind・tags・created_at）とともに示す。
 * 要求は 1 件ずつ順番に表示する。napplet ごとの待ち件数には上限を設け、
 * napplet が取り除かれたらその napplet の待ち要求は拒否で終わらせる。
 * 表示はすべて textContent で行い、napplet 由来の文字列を HTML として扱わない。
 */
import type { Confirm, ConfirmRequest } from './signer.js';

export interface ConfirmDialogElements {
  dialog: HTMLDialogElement;
  title: HTMLElement;
  napplet: HTMLElement;
  details: HTMLPreElement;
  allow: HTMLButtonElement;
  deny: HTMLButtonElement;
}

/** napplet 1 つあたりの未処理の確認要求の上限。超えた分は表示せず拒否する。 */
export const MAX_PENDING_PER_NAPPLET = 3;

/** created_at が現在時刻からこれ以上ずれていたら警告する（秒）。 */
export const CREATED_AT_SKEW_WARNING_SECONDS = 10 * 60;

/** 確認ダイアログに表示する本文を組み立てる（テスト用に分離）。 */
export function describeRequest(
  request: ConfirmRequest,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): { title: string; details: string } {
  const { event, encryption } = request;
  const title = encryption
    ? `kind ${event.kind} の暗号化イベント（${encryption.scheme}）に署名して送信しますか？`
    : `kind ${event.kind} のイベントに署名して送信しますか？`;
  const skew = event.created_at - nowSeconds;
  const warning =
    Math.abs(skew) > CREATED_AT_SKEW_WARNING_SECONDS
      ? `⚠ created_at が現在時刻から ${Math.round(skew / 60)} 分ずれています`
      : undefined;
  const body = {
    ...(warning ? { warning } : {}),
    kind: event.kind,
    created_at: `${event.created_at} (${new Date(event.created_at * 1000).toISOString()})`,
    tags: event.tags,
    ...(encryption
      ? {
          encryption: {
            scheme: encryption.scheme,
            recipient: encryption.peerPubkey,
            plaintext: encryption.plaintext,
          },
        }
      : { content: event.content }),
  };
  return { title, details: JSON.stringify(body, null, 2) };
}

/** napplet の identity を短く表示する（dTag は napplet の自己申告、ハッシュはバイト列から計算）。 */
export function describeSource(request: ConfirmRequest): string {
  const { dTag, aggregateHash } = request.source;
  return `${dTag}（artifact ${aggregateHash.slice(0, 16)}…）`;
}

export interface ConfirmDialog {
  confirm: Confirm;
  /** napplet の待ち要求（表示中を含む）をすべて拒否で終わらせる。 */
  cancelWindow(windowId: string): void;
}

interface Pending {
  request: ConfirmRequest;
  resolve: (answer: boolean) => void;
}

export function createConfirmDialog(el: ConfirmDialogElements): ConfirmDialog {
  const queue: Pending[] = [];
  let active: (Pending & { finish: (answer: boolean) => void }) | null = null;

  const countFor = (windowId: string) =>
    queue.filter((p) => p.request.source.windowId === windowId).length +
    (active?.request.source.windowId === windowId ? 1 : 0);

  const showNext = () => {
    if (active) return;
    const next = queue.shift();
    if (!next) return;
    let text: { title: string; details: string };
    try {
      text = describeRequest(next.request);
    } catch {
      // 表示できない要求は拒否し、後ろの要求を止めない。
      next.resolve(false);
      showNext();
      return;
    }
    const { title, details } = text;
    el.title.textContent = title;
    el.napplet.textContent = describeSource(next.request);
    el.details.textContent = details;

    const finish = (answer: boolean) => {
      el.allow.removeEventListener('click', onAllow);
      el.deny.removeEventListener('click', onDeny);
      el.dialog.removeEventListener('cancel', onCancel);
      if (el.dialog.open) el.dialog.close();
      active = null;
      next.resolve(answer);
      showNext();
    };
    const onAllow = () => finish(true);
    const onDeny = () => finish(false);
    // Escape は拒否として扱う。
    const onCancel = (event: Event) => {
      event.preventDefault();
      finish(false);
    };
    active = { ...next, finish };
    el.allow.addEventListener('click', onAllow);
    el.deny.addEventListener('click', onDeny);
    el.dialog.addEventListener('cancel', onCancel);
    el.dialog.showModal();
    // 初期フォーカスは拒否側に置く。
    el.deny.focus();
  };

  return {
    confirm(request) {
      if (countFor(request.source.windowId) >= MAX_PENDING_PER_NAPPLET) {
        return Promise.resolve(false);
      }
      return new Promise<boolean>((resolve) => {
        queue.push({ request, resolve });
        showNext();
      });
    },
    cancelWindow(windowId) {
      for (let i = queue.length - 1; i >= 0; i--) {
        if (queue[i].request.source.windowId === windowId) {
          const [removed] = queue.splice(i, 1);
          removed.resolve(false);
        }
      }
      if (active?.request.source.windowId === windowId) active.finish(false);
    },
  };
}
