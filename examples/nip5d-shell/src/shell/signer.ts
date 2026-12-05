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

/** shell の確認ダイアログに渡す内容。 */
export type ConfirmRequest =
  | { action: 'sign'; source: NappletSource; event: EventTemplate }
  | {
      action: 'encrypt';
      source: NappletSource;
      scheme: EncryptionScheme;
      peerPubkey: string;
      plaintext: string;
    };

export type Confirm = (request: ConfirmRequest) => Promise<boolean>;

export interface ConfirmedSignerOptions {
  base: BaseSigner;
  source: NappletSource;
  confirm: Confirm;
  /** ログイン時に取得済みの pubkey。nosskey への再問い合わせ（＝同意）を避ける。 */
  pubkey: string;
  /** ログイン時に取得済みのリレー設定。 */
  relays: RelayMap;
  /** 直前に shell 自身が暗号化した暗号文。署名時の確認省略に使う（呼び出し側で共有）。 */
  pendingCiphertexts?: Set<string>;
}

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
  const pendingCiphertexts = options.pendingCiphertexts ?? new Set<string>();

  const encryptWith = (scheme: EncryptionScheme): EncryptionApi => ({
    async encrypt(peerPubkey, plaintext) {
      const ok = await confirm({ action: 'encrypt', source, scheme, peerPubkey, plaintext });
      if (!ok) throw new SignerDeniedError(`${scheme} encryption denied by shell user`);
      const ciphertext = await base[scheme].encrypt(peerPubkey, plaintext);
      // 直後の signEvent は同じ要求（publishEncrypted）の続きなので確認を省く。
      pendingCiphertexts.add(ciphertext);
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
      const fromOwnEncryption = pendingCiphertexts.delete(event.content);
      if (!fromOwnEncryption) {
        if (looksLikeCiphertext(event.content)) {
          throw new SignerDeniedError(
            'refusing to sign content that looks like ciphertext (use relay.publishEncrypted)'
          );
        }
        const ok = await confirm({ action: 'sign', source, event });
        if (!ok) throw new SignerDeniedError('signing denied by shell user');
      }
      return toSignedEvent(await base.signEvent(event));
    },
    nip44: encryptWith('nip44'),
    nip04: encryptWith('nip04'),
  };
}
