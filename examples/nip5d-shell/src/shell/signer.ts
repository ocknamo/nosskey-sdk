/**
 * napplet ごとの確認を挟んだ NIP-07 形 signer。
 *
 * kehto runtime は `relay.publish` で `signEvent(template)`、`relay.publishEncrypted`
 * で `nip44|nip04.encrypt(recipient, plaintext)` → `signEvent(...)` を呼ぶ。
 * ここでは nosskey（NosskeyIframeClient）の前に shell 独自の確認を挟み、
 * どの napplet の要求かをユーザーに示す。nosskey 側の同意ダイアログは別途出る
 * （PoC では二重の同意を許容する）。
 */
import type {
  EncryptionApi,
  EventTemplate,
  NappletSource,
  Nip5dSigner,
  RelayMap,
  SignedEvent,
} from '../contract.js';

/** 鍵を持つ側（NosskeyIframeClient）の必要部分。 */
export interface BaseSigner {
  signEvent(event: {
    kind: number;
    content: string;
    tags?: string[][];
    created_at?: number;
  }): Promise<{
    id?: string;
    pubkey?: string;
    sig?: string;
    kind: number;
    content: string;
    tags?: string[][];
    created_at?: number;
  }>;
  nip44: Pick<EncryptionApi, 'encrypt'>;
  nip04: Pick<EncryptionApi, 'encrypt'>;
}

export type EncryptionScheme = 'nip44' | 'nip04';

/** shell 自身が暗号化した内容の記録（publishEncrypted の署名確認で平文を見せるため）。 */
export interface PendingEncryption {
  scheme: EncryptionScheme;
  peerPubkey: string;
  plaintext: string;
}

/**
 * shell の確認ダイアログに渡す内容。確認は署名の直前に 1 回だけ行い、
 * 署名されるイベント全体（kind・tags・created_at を含む）を必ず見せる。
 * publishEncrypted の場合は、暗号化前の平文と宛先も `encryption` で併せて見せる。
 */
export interface ConfirmRequest {
  action: 'sign';
  source: NappletSource;
  event: EventTemplate;
  encryption?: PendingEncryption;
}

export type Confirm = (request: ConfirmRequest) => Promise<boolean>;

export interface ConfirmedSignerOptions {
  base: BaseSigner;
  source: NappletSource;
  confirm: Confirm;
  /** ログイン時に取得済みの pubkey。nosskey への再問い合わせ（＝同意）を避ける。 */
  pubkey: string;
  /** ログイン時に取得済みのリレー設定。 */
  relays: RelayMap;
  /**
   * shell 自身が暗号化した暗号文 → 暗号化の内容。napplet ごとに呼び出し側で共有する。
   * 署名確認で平文を見せることと、暗号文らしい content の拒否から除外することにだけ使う。
   * 確認そのものは省略しない。
   */
  pendingEncryptions?: Map<string, PendingEncryption>;
}

/** napplet 1 つあたりに保持する暗号化記録の上限（署名されずに残ったものの掃除を兼ねる）。 */
export const MAX_PENDING_ENCRYPTIONS = 16;

export class SignerDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignerDeniedError';
  }
}

const NIP04_PATTERN = /^[A-Za-z0-9+/]+={0,2}\?iv=[A-Za-z0-9+/]+={0,2}$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * 暗号文らしい content かを判定する（NIP-5D: shell は暗号文と思われるものを
 * `relay.publish` で署名・送信すべきでない）。ヒューリスティックであり完全ではない。
 * - NIP-04: `<base64>?iv=<base64>`
 * - NIP-44 v2: base64 で、復号後の先頭バイトが 0x02、長さが最小ペイロード以上
 */
export function looksLikeCiphertext(content: string): boolean {
  const trimmed = content.trim();
  if (NIP04_PATTERN.test(trimmed)) return true;
  // NIP-44 v2 の最小ペイロードは base64 で 132 文字。
  if (trimmed.length < 132 || !BASE64_PATTERN.test(trimmed)) return false;
  try {
    return atob(trimmed.slice(0, 4)).charCodeAt(0) === 0x02;
  } catch {
    return false;
  }
}

function normalizeTemplate(template: EventTemplate): EventTemplate {
  return {
    kind: template.kind,
    content: String(template.content ?? ''),
    tags: Array.isArray(template.tags) ? template.tags : [],
    created_at:
      typeof template.created_at === 'number' ? template.created_at : Math.floor(Date.now() / 1000),
  };
}

function toSignedEvent(event: Awaited<ReturnType<BaseSigner['signEvent']>>): SignedEvent {
  if (!event.id || !event.pubkey || !event.sig || typeof event.created_at !== 'number') {
    throw new Error('signer returned an incomplete event');
  }
  return {
    id: event.id,
    pubkey: event.pubkey,
    sig: event.sig,
    kind: event.kind,
    content: event.content,
    tags: event.tags ?? [],
    created_at: event.created_at,
  };
}

/**
 * napplet 1 つ分の確認付き signer を作る。
 * decrypt は napplet に提供しない（NIP-5D の NAP には decrypt 要求がない）。
 */
export function createConfirmedSigner(options: ConfirmedSignerOptions): Nip5dSigner {
  const { base, source, confirm, pubkey, relays } = options;
  const pendingEncryptions = options.pendingEncryptions ?? new Map<string, PendingEncryption>();

  const encryptWith = (scheme: EncryptionScheme): EncryptionApi => ({
    // 暗号化の結果は napplet に返らず、runtime が続けて signEvent に渡す（publishEncrypted）。
    // そのため shell の確認は署名時にまとめて行い、ここでは暗号化の内容を記録するだけにする。
    async encrypt(peerPubkey, plaintext) {
      const ciphertext = await base[scheme].encrypt(peerPubkey, plaintext);
      pendingEncryptions.set(ciphertext, { scheme, peerPubkey, plaintext });
      while (pendingEncryptions.size > MAX_PENDING_ENCRYPTIONS) {
        const oldest = pendingEncryptions.keys().next().value;
        if (oldest === undefined) break;
        pendingEncryptions.delete(oldest);
      }
      return ciphertext;
    },
    async decrypt() {
      throw new SignerDeniedError('decrypt is not offered to napplets');
    },
  });

  return {
    async getPublicKey() {
      return pubkey;
    },
    async getRelays() {
      return relays;
    },
    async signEvent(template) {
      const event = normalizeTemplate(template);
      const encryption = pendingEncryptions.get(event.content);
      // 記録は一度きり。同じ暗号文を別のイベントで再利用させない。
      pendingEncryptions.delete(event.content);
      if (!encryption && looksLikeCiphertext(event.content)) {
        throw new SignerDeniedError(
          'refusing to sign content that looks like ciphertext (use relay.publishEncrypted)'
        );
      }
      const ok = await confirm({
        action: 'sign',
        source,
        event,
        ...(encryption ? { encryption } : {}),
      });
      if (!ok) throw new SignerDeniedError('signing denied by shell user');
      return toSignedEvent(await base.signEvent(event));
    },
    nip44: encryptWith('nip44'),
    nip04: encryptWith('nip04'),
  };
}
