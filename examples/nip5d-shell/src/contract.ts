/**
 * 外側 shell（index.html）と stage（stage.html）の間の契約。
 *
 * 2 文書は同一オリジンなので、stage は `window.parent.__nip5dShell` を直接
 * 参照する（postMessage は使わない）。同一オリジンの文書は互いの DOM やグローバルに
 * 触れるため、境界はオリジンそのもの。このオリジンに他のページを置かないこと。nosskey の iframe と秘密鍵の操作は
 * 外側だけが持ち、stage は「どの napplet の要求か」を添えて signer を借りる。
 */

/** NIP-01 の未署名イベント（napplet が relay.publish で渡す形）。 */
export interface EventTemplate {
  kind: number;
  content: string;
  tags: string[][];
  created_at: number;
}

/** NIP-01 の署名済みイベント。 */
export interface SignedEvent extends EventTemplate {
  id: string;
  pubkey: string;
  sig: string;
}

/** NIP-07 `getRelays()` の戻り値の形。 */
export type RelayMap = Record<string, { read: boolean; write: boolean }>;

/** 要求元 napplet の identity（runtime が bytes から計算したもの）。 */
export interface NappletSource {
  windowId: string;
  dTag: string;
  aggregateHash: string;
}

/** NIP-07 互換の暗号化 API。 */
export interface EncryptionApi {
  encrypt(peerPubkey: string, plaintext: string): Promise<string>;
  decrypt(peerPubkey: string, ciphertext: string): Promise<string>;
}

/** kehto runtime が `AuthHooks.getSigner()` に求める NIP-07 形の signer。 */
export interface Nip5dSigner {
  getPublicKey(): Promise<string>;
  getRelays(): Promise<RelayMap>;
  signEvent(template: EventTemplate): Promise<SignedEvent>;
  nip44: EncryptionApi;
  nip04: EncryptionApi;
}

/** 外側 shell が stage に公開する API。 */
export interface ShellHostApi {
  /** ログイン中の pubkey。未ログインなら null。 */
  getUserPubkey(): string | null;
  /** ログイン時に取得したリレー設定（NIP-07 getRelays 形）。 */
  getRelayMap(): RelayMap;
  /** 読み取りに使うリレー URL。 */
  getReadRelays(): string[];
  /** 書き込みに使うリレー URL。 */
  getWriteRelays(): string[];
  /** 指定 napplet 用の確認付き signer。未ログインなら null。 */
  getSigner(source: NappletSource): Nip5dSigner | null;
  /** napplet が取り除かれたときに呼ぶ。その napplet の待ち中の確認と記録を捨てる。 */
  forgetNapplet(windowId: string): void;
  /** 外側のログに 1 行追加する。 */
  log(line: string): void;
  /** ログイン状態の変化を購読する（ログアウト時は空文字）。 */
  onIdentityChanged(listener: (pubkey: string) => void): () => void;
}

declare global {
  interface Window {
    __nip5dShell?: ShellHostApi;
  }
}
