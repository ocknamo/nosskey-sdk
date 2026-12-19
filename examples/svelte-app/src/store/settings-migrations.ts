import { DEFAULT_CACHE_TTL_SECONDS } from './secret-cache-settings.js';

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
 *   何もしない」ように書くこと（新規ストレージでも安全に流せるように）。
 * - 1 件ごとにバージョンを保存するので、途中で失敗してもそこまでの進捗は残り、
 *   失敗したものは次回起動時に再試行される。
 * - 保存バージョンが手元の最新より大きい（新しいアプリで書かれた後に古い版を
 *   開いた）場合は何もしない。
 */

/** 移行済みバージョンを保存するキー。 */
export const SETTINGS_VERSION_KEY = 'nosskey_settings_version';

export interface SettingsMigration {
  /** 1 から始まる連番。配列内で昇順に並べる。 */
  readonly version: number;
  /** 何を移行するかの説明（ログ・レビュー用）。 */
  readonly description: string;
  readonly migrate: (storage: Storage) => void;
}

export const SETTINGS_MIGRATIONS: readonly SettingsMigration[] = [
  {
    version: 1,
    description: 'キャッシュ TTL の旧既定値 300 秒を新既定値（30 分）へ移行',
    migrate: (storage) => {
      // 旧版は初期化時に既定値 '300' をストレージへ書き戻していたため、設定画面を
      // 触っていない既存ユーザーにも '300' が残っている。明示的に 300 を選んだ人とは
      // 区別できないが、旧既定値と完全一致する場合のみ置き換える。
      if (storage.getItem('nosskey_cache_timeout') === '300') {
        storage.setItem('nosskey_cache_timeout', String(DEFAULT_CACHE_TTL_SECONDS));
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
 * モジュール初期化時、設定を読み込む前に 1 回だけ呼ぶ。`reloadSettings` は
 * 「読み込み中にストレージへ書き込まない」契約を持つため、そちらでは呼ばない。
 * マイグレーションが例外を投げた場合はそこで中断して例外を伝播する（以降は未実行、
 * バージョンも進めない）。
 */
export function runSettingsMigrations(
  storage: Storage | null,
  migrations: readonly SettingsMigration[] = SETTINGS_MIGRATIONS
): void {
  if (!storage) return;
  const current = readSettingsVersion(storage);
  for (const migration of migrations) {
    if (migration.version <= current) continue;
    migration.migrate(storage);
    storage.setItem(SETTINGS_VERSION_KEY, String(migration.version));
  }
}
