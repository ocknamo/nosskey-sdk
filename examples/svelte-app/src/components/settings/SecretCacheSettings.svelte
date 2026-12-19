<script lang="ts">
import { i18n } from '../../i18n/i18n-store.js';
import { clearSecretCache, getNosskeyManager } from '../../services/nosskey-manager.service.js';
import {
  cacheSecrets,
  cacheTimeout,
  DEFAULT_CACHE_TTL_SECONDS,
  MAX_CACHE_TTL_SECONDS,
  MIN_CACHE_TTL_SECONDS,
  parseCacheTimeoutInput,
} from '../../store/secret-cache-settings.js';
import Button from '../ui/button/Button.svelte';
import CardSection from '../ui/CardSection.svelte';
import SettingMessage from '../ui/SettingMessage.svelte';

// 状態変数
let cacheSettingMessage = $state('');
let cacheMessageType = $state<'success' | 'error'>('success');
let isCaching = $state(true);
let timeoutSeconds = $state(DEFAULT_CACHE_TTL_SECONDS); // 直後の subscribe でストア値に同期される

// ストアを監視して更新
cacheSecrets.subscribe((value) => {
  isCaching = value;
});

cacheTimeout.subscribe((value) => {
  timeoutSeconds = value;
});

// NosskeyManagerのシングルトンインスタンスを取得
const keyManager = getNosskeyManager();

// メッセージ表示。前のメッセージの消去タイマーが新しいメッセージを早く消さないよう、
// 表示のたびに前のタイマーを取り消す。
let messageTimer: ReturnType<typeof setTimeout> | undefined;
function showMessage(type: 'success' | 'error', message: string, durationMs = 3000) {
  clearTimeout(messageTimer);
  cacheMessageType = type;
  cacheSettingMessage = message;
  messageTimer = setTimeout(() => {
    cacheSettingMessage = '';
  }, durationMs);
}

// キャッシュ設定を更新する関数
function updateCacheSetting(value: boolean) {
  // storeを更新（keyManager.serviceがサブスクライブして自動的に反映）
  cacheSecrets.set(value);
  showMessage('success', $i18n.t.settings.cacheSettings.saved);
}

// タイムアウト設定を更新
function updateTimeoutSetting(event: Event) {
  const input = event.target as HTMLInputElement;
  const value = parseCacheTimeoutInput(input.value);
  if (value === null) {
    // 範囲外・非数値・小数は保存せず、入力欄を現在の設定値に戻して警告する。
    // value 属性は timeoutSeconds と同値のままで再描画されないため、DOM を直接戻す。
    input.value = String(timeoutSeconds);
    showMessage(
      'error',
      $i18n.t.settings.cacheSettings.timeoutOutOfRange
        .replace('{min}', String(MIN_CACHE_TTL_SECONDS))
        .replace('{max}', String(MAX_CACHE_TTL_SECONDS)),
      5000
    );
    return;
  }
  // 現在値と同じ値はストアが変化しないため保存されない（既定値利用者のまま扱われる）。
  // 「既定値と同じ値を明示的に選んだ」ことは区別しない仕様。
  cacheTimeout.set(value); // keyManager.serviceがサブスクライブして自動的に反映
  showMessage('success', $i18n.t.settings.cacheSettings.saved);
}

// キャッシュをクリアする関数
function clearCache() {
  const success = clearSecretCache();

  if (success) {
    showMessage('success', $i18n.t.settings.cacheSettings.clearSuccess);
  } else {
    showMessage('error', $i18n.t.settings.cacheSettings.clearError);
  }
}
</script>

<CardSection title={$i18n.t.settings.cacheSettings.title}>
  <p>
    {$i18n.t.settings.cacheSettings.description}
  </p>

  <div class="cache-settings">
    <div class="radio-group">
      <label>
        <input
          type="radio"
          name="cache-setting"
          value="true"
          checked={isCaching}
          onclick={() => updateCacheSetting(true)}
        />
        {$i18n.t.settings.cacheSettings.enabled}
      </label>
      <label>
        <input
          type="radio"
          name="cache-setting"
          value="false"
          checked={!isCaching}
          onclick={() => updateCacheSetting(false)}
        />
        {$i18n.t.settings.cacheSettings.disabled}
      </label>
    </div>

    {#if isCaching}
      <div class="timeout-setting">
        <label for="timeout-seconds"
          >{$i18n.t.settings.cacheSettings.timeoutLabel}：</label
        >
        <input
          id="timeout-seconds"
          type="number"
          min={MIN_CACHE_TTL_SECONDS}
          max={MAX_CACHE_TTL_SECONDS}
          value={timeoutSeconds}
          onchange={updateTimeoutSetting}
        />
      </div>
    {/if}

    <div class="cache-clear">
      <h3>{$i18n.t.settings.cacheSettings.clearTitle}</h3>
      <p>{$i18n.t.settings.cacheSettings.clearDescription}</p>
      <Button variant="secondary" onclick={clearCache}>
        {$i18n.t.settings.cacheSettings.clearButton}
      </Button>
    </div>

    <SettingMessage message={cacheSettingMessage} type={cacheMessageType} />
  </div>
</CardSection>

<style>
  p {
    margin-bottom: 15px;
    color: var(--color-text-secondary);
    transition: color 0.3s ease;
  }

  .cache-settings {
    margin-top: 15px;
  }

  .radio-group {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin: 15px 0;
  }

  .radio-group label {
    display: flex;
    align-items: center;
    cursor: pointer;
  }

  .radio-group input[type="radio"] {
    margin-right: 10px;
  }

  .timeout-setting {
    margin-top: 15px;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .timeout-setting input {
    padding: 8px;
    border-radius: 8px;
    border: 1px solid var(--color-border);
    background-color: var(--color-card);
    color: var(--color-text);
    max-width: 200px;
    transition:
      border-color 0.3s ease,
      background-color 0.3s ease,
      color 0.3s ease;
  }

  .cache-clear {
    margin-top: 20px;
  }
</style>
