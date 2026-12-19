<script lang="ts">
import { i18n } from '../../i18n/i18n-store.js';
import { clearSecretCache, getNosskeyManager } from '../../services/nosskey-manager.service.js';
import {
  cacheSecrets,
  cacheTimeout,
  clampCacheTimeout,
  DEFAULT_CACHE_TTL_SECONDS,
  MAX_CACHE_TTL_SECONDS,
  MIN_CACHE_TTL_SECONDS,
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

// キャッシュ設定を更新する関数
function updateCacheSetting(value: boolean) {
  // storeを更新（keyManager.serviceがサブスクライブして自動的に反映）
  cacheSecrets.set(value);

  cacheMessageType = 'success';
  cacheSettingMessage = $i18n.t.settings.cacheSettings.saved;
  setTimeout(() => {
    cacheSettingMessage = '';
  }, 3000);
}

// タイムアウト設定を更新
function updateTimeoutSetting(event: Event) {
  const input = event.target as HTMLInputElement;
  // 範囲外・非数値（空欄含む）はすべて clampCacheTimeout に委ねて端 / 既定値へ
  // 丸め、入力欄にも丸めた値を反映する（NaN→既定値）。cacheTimeout ストアも
  // set 時にクランプするため二重防御。
  const value = clampCacheTimeout(Number.parseInt(input.value, 10));
  timeoutSeconds = value;
  cacheTimeout.set(value); // keyManager.serviceがサブスクライブして自動的に反映

  cacheMessageType = 'success';
  cacheSettingMessage = $i18n.t.settings.cacheSettings.saved;
  setTimeout(() => {
    cacheSettingMessage = '';
  }, 3000);
}

// キャッシュをクリアする関数
function clearCache() {
  const success = clearSecretCache();

  if (success) {
    cacheMessageType = 'success';
    cacheSettingMessage = $i18n.t.settings.cacheSettings.clearSuccess;
  } else {
    cacheMessageType = 'error';
    cacheSettingMessage = $i18n.t.settings.cacheSettings.clearError;
  }

  // 3秒後にメッセージをクリア
  setTimeout(() => {
    cacheSettingMessage = '';
  }, 3000);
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
