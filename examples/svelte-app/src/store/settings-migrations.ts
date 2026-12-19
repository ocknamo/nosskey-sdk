/**
 * 永続化済み設定のスキーママイグレーション。
 *
 * 設定ストレージに「どのバージョンまで移行済みか」を整数で 1 つだけ保存し、
 * それより新しいマイグレーションだけを番号順に 1 回ずつ実行する。既定値の変更や
 * キー名・値形式の変更で既存ユーザーの保存値を書き換えたくなったら、
 * `SETTINGS_MIGRATIONS` の末尾に次の番号のエントリを追加する。
 *
 * - バージョンキーが無い（既存ユーザー・新規ユーザーとも）場合は 0 とみなし、
 *   全マイグレーションを実行する。各マイグレーションは「該当する保存値が無ければ
 *   何もしない」かつ冪等に書くこと（新規ストレージでも、バージョン保存に失敗して
 *   再実行されても安全なように）。
 * - 各マイグレーションは書いた時点の値をリテラルで持ち、`DEFAULT_*` のような
 *   将来変わりうる定数を参照しないこと（参照すると過去の移行の意味が黙って変わる）。
 * - 破損したバージョン値は 0 とみなして全件再実行する。バージョンキーだけが壊れた
 *   場合に過去の移行がもう一度走るが、改ざん時の挙動として許容する。
 * - 1 件ごとにバージョンを保存するので、途中で失敗してもそこまでの進捗は残り、
 *   失敗したものは次回起動時に再試行される。
 * - 保存バージョンが手元の最新より大きい（新しいアプリで書かれた後に古い版を
 *   開いた）場合は何もしない。
 *
 * キャッシュ設定は「キーが無い＝既定値を使っている」と扱う（`app-state.ts` の
 * `subscribeToChanges` 参照）。既定値の変更そのものにはマイグレーションは不要で、
 * 旧版が既定値を書き戻していた分を取り除くために v1 / v2 がある。
 */

/** 移行済みバージョンを保存するキー。 */
export const SETTINGS_VERSION_KEY = 'nosskey_settings_version';

export interface SettingsMigration {
  /** 1 から始まる連番。配列内で昇順に並べる。 */
  readonly version: number;
  /** 何を移行するかの説明（レビュー用。実行時には使わない）。 */
  readonly description: string;
  readonly migrate: (storage: Storage) => void;
}

export const SETTINGS_MIGRATIONS: readonly SettingsMigration[] = [
  {
    version: 1,
    description: 'キャッシュ TTL の旧既定値 300 秒の保存値を削除し、既定値の利用に戻す',
    migrate: (storage) => {
      // 旧版は初期化時に既定値 '300' をストレージへ書き戻していたため、設定画面を
      // 触っていない既存ユーザーにも '300' が残っている。明示的に 300 を選んだ人とは
      // 区別できないが、旧既定値と完全一致する場合は既定値利用者とみなして削除する。
      if (storage.getItem('nosskey_cache_timeout') === '300') {
        storage.removeItem('nosskey_cache_timeout');
      }
    },
  },
  {
    version: 2,
    description: '秘密鍵キャッシュ有効化の旧既定値 true の保存値を削除し、既定値の利用に戻す',
    migrate: (storage) => {
      // v1 と同じ理由で、既定値 'true' が書き戻されたまま残っているものを削除する。
      if (storage.getItem('nosskey_cache_secrets') === 'true') {
        storage.removeItem('nosskey_cache_secrets');
      }
    },
  },
];

/** 保存済みバージョンを読む。未保存・破損値は 0（未移行）とみなす。 */
function readSettingsVersion(storage: Storage): number {
  const raw = storage.getItem(SETTINGS_VERSION_KEY);
  if (raw === null) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * 未実行のマイグレーションを番号順に実行し、各完了時にバージョンを保存する。
 *
 * 直接は呼ばず、`app-state.ts` の `migrateSettingsStorage` 経由で使う（モジュール
 * 初期化時と、埋め込み iframe のストレージ切り替え直後）。
 * マイグレーションが例外を投げた場合はそこで中断して例外を伝播する（以降は未実行、
 * バージョンも進めない）。
 *
 * `versionStorage` を渡すと、バージョンキーだけをそちらで読み書きする（旧値の
 * 読み取り・削除は `storage`）。cookie ミラーにバージョンを共有しないために使う。
 */
export function runSettingsMigrations(
  storage: Storage | null,
  migrations: readonly SettingsMigration[] = SETTINGS_MIGRATIONS,
  versionStorage: Storage | null = storage
): void {
  if (!storage || !versionStorage) return;
  const current = readSettingsVersion(versionStorage);
  for (const migration of migrations) {
    if (migration.version <= current) continue;
    migration.migrate(storage);
    versionStorage.setItem(SETTINGS_VERSION_KEY, String(migration.version));
  }
}
