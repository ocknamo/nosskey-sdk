# nip5d-shell

nosskey を signer にした [NIP-5D](https://github.com/nostr-protocol/nips/pull/2303)（nostr web applets、draft）shell の PoC です。目的は **nosskey（`nosskey-iframe` の `NosskeyIframeClient`）が NIP-5D shell の signer として使えるかを確かめること** で、shell 本体には [kehto](https://github.com/kehto/web)（`@kehto/shell` / `@kehto/runtime` / `@kehto/services`）を使います。

> **注意:** NIP-5D・NAP・kehto はいずれも draft / alpha です。依存はバージョンを固定しています（`package.json`）。上げるときは型定義と挙動の変化を確認してください。

## 構成

```
index.html（外側 shell。CSP: frame-src 'self' https://nosskey.app http://localhost:*）
 ├─ NosskeyIframeClient ─▶ iframe: nosskey.app/#/iframe（またはローカル svelte-app）
 ├─ window.__nip5dShell（ShellHostApi）  ← stage が同一オリジンで参照する
 ├─ 確認ダイアログ（どの napplet が何を求めているか）／ログ／暗号文の復号ツール
 └─ iframe: stage.html（同一オリジン。CSP: frame-src 'none'）
      ├─ kehto の ShellBridge（window の message → bridge.handleMessage）
      ├─ services: identity（createIdentityService）、relay（createRelayPoolService + nostr-tools SimplePool）
      └─ napplet の iframe（sandbox="allow-scripts"、srcdoc = prepareNappletSrcdoc(...)）
```

### なぜ 2 文書に分けるのか

kehto は、napplet を置く文書に `Content-Security-Policy: frame-src 'none'` を求めます（`renderNappletFramePolicyMeta()`）。napplet が最初の load より前に自分の frame を別 URL へ遷移させると、NIP-5D の「文書の差し替え」検出をすり抜けるためです。この CSP の下では URL を持つ iframe（nosskey.app）を置けません。そこで、nosskey を置く外側の文書と、napplet を置く stage 文書を分けています。

- stage は外側と同一オリジンなので、`window.parent.__nip5dShell` を直接呼べます。逆に言えば、**同一オリジンの文書なら誰でも signer を借りられ、確認に表示する napplet 名も名乗れます**。そのため、このオリジンに他のページを置かないことが前提です。公開版はこの前提を満たしていません（「公開版」の節を参照）。本番では API の受け渡し方を見直します。
- napplet は opaque origin（`allow-same-origin` なし）なので、`__nip5dShell` にも外側にも触れません。

### 署名の流れ

| napplet → shell（NAP） | shell が行うこと |
|---|---|
| `identity.getPublicKey` | ログイン時に取得済みの pubkey を返す（nosskey には問い合わせない） |
| `relay.publish`（未署名テンプレート） | shell の確認 → nosskey の `signEvent`（nosskey の同意）→ リレーへ送信 |
| `relay.publishEncrypted` | nosskey の `nip44`/`nip04.encrypt`（同意）→ shell の確認（イベント全体と平文・宛先）→ `signEvent`（同意）→ 送信 |
| `relay.subscribe` | リレーから取得して返す（鍵は使わない） |

- shell の確認は**署名の直前に必ず 1 回**行い、署名されるイベント全体（kind・tags・created_at）を表示します。publishEncrypted では、runtime がテンプレートの content だけを暗号文に差し替えて署名に回すため、暗号化前の平文と宛先も同じ確認に表示します（暗号化の時点では kind などが分からないので、確認は署名時にまとめています）。created_at が現在時刻から 10 分以上ずれていると警告します。
- 確認ダイアログには napplet の dTag と artifact ハッシュも表示します。nosskey の同意ダイアログには shell のオリジンしか出ないためです。ハッシュは shell がバイト列から計算した値で、dTag は napplet が `<meta name="napplet-id">` で自己申告した値です。
- napplet が送るテンプレートは、kind（0〜65535 の整数）・created_at（unix 秒）・tags（`string[][]`）を検証し、外れたものは確認を出さずに拒否します。
- publishEncrypted では nosskey の暗号化の同意（napplet が決めた平文が表示される）が shell の確認より先に出ます。これを連打されないよう、napplet ごとに「暗号化中または署名待ち」は 1 件までにしています。
- 署名と暗号化は shell 全体で 1 件ずつ順番に実行します（`src/shell/serial-queue.ts`）。shell の確認ダイアログは最前面（top layer）に出るため、nosskey の同意画面と同時に開くと、同意画面が下に隠れて操作できなくなるからです。外側の復号ツールも同じ順番待ちを通ります。
  - napplet 1 つあたりの順番待ちは 3 件までで、超えた分はすぐに拒否します。ただし、受け付け済みの publishEncrypted の続き（暗号化した暗号文への署名）は、上限で捨てません。
  - 暗号化の順番待ちは napplet ごとに 1 件までです。
  - napplet を破棄したときやログアウトしたときは、まだ始まっていない要求を拒否で終わらせます。すでに nosskey の同意画面が出ている要求はそのまま残ります（許可しても結果は捨てられます）。
  - nosskey-iframe の要求は 60 秒でタイムアウトしますが、nosskey の同意画面は閉じずに残ります。その間に次の要求へ進むと、確認ダイアログが同意画面の上に重なることがあります。PoC ではこの重なりは対処していません。
- `relay.publish` で暗号文らしい content が来た場合は署名しません（NIP-5D の SHOULD NOT。判定はヒューリスティック）。
- napplet に `window.nostr`（NIP-07）は渡しません。napplet には decrypt も提供しません。

## 公開版

`main` にマージされると、parent-sample と同じ GitHub Pages のサブパスに公開されます（`.github/workflows/deploy.yml`）。

<https://ocknamo.github.io/nosskey-sdk/nip5d-shell/>

公開版には PoC としての割り切りがあります。

- **同一オリジンの前提は満たしていません。** オリジンは `ocknamo.github.io` で、parent-sample や同じアカウントの他の GitHub Pages と共有です。
- **nosskey の「信頼」はオリジン単位で共有されます。** nosskey の同意画面に出るオリジンは `ocknamo.github.io` です。
  - parent-sample でこのオリジンを信頼（常に許可）していると、この PoC では nosskey 側の同意が出ず、shell の確認だけが関門になります。
  - 逆に、**この PoC の同意画面でオリジンを信頼すると、parent-sample や同じアカウントの他の GitHub Pages でも、nosskey の同意なしに署名や暗号化が通るようになります。** parent-sample には shell の確認がありません。この PoC では「常に許可」を選ばず、「今回だけ許可」を使ってください。
  - nosskey の設定で、操作ごとに「常に許可」にしている場合は、オリジンに関係なく同意が省略されます。
  - 復号（decrypt）だけは、常に nosskey の同意が出ます。
- **クリックジャッキング対策がありません。** GitHub Pages では `frame-ancestors` などの HTTP ヘッダーを付けられないため、他のサイトがこのページを iframe に埋め込めます。
- **実際のリレーに送信します**（下の「起動」の注意を参照）。
- 署名 iframe の候補にある `http://localhost/#/iframe` はローカル開発用です。公開版からは使えないことがあります。

## 起動

```sh
npm install
npm run build -w nosskey-sdk && npm run build -w nosskey-iframe
npm run dev -w nip5d-shell   # http://localhost:5175
```

1. 「接続してログイン」を押し、nosskey の同意ダイアログで接続を許可します。
2. stage の「テスト napplet を読み込む」を押します（`napplets/signer-test/index.html`）。
3. napplet のボタン 1〜5 で、それぞれの経路を確かめます。
   - 1: identity.getPublicKey
   - 2: relay.publish
   - 3: relay.publishEncrypted（nip44 / nip04、自分宛て）
   - 4: relay.subscribe
   - 5: サンドボックスの確認（`window.nostr` が無いこと、`fetch` と `localStorage` が使えないこと、親に触れないこと）
4. 送った暗号文は、外側の「確認用：暗号文の復号」で元の平文に戻ることを確かめられます。

本番の nosskey.app を使うと、**ボタン 2・3 は実際のリレー（nosskey に設定したリレー）にイベントを送ります。** 試すときはテスト用のアカウントを使ってください。

### ローカルの svelte-app を signer にする

svelte-app は rpId に `location.host` を使うため、ポート付きのホスト（`localhost:5173`）ではパスキーを作れません。ポート 80 で起動し、URL 欄に `http://localhost/#/iframe` を入れてください。

```sh
cd examples/svelte-app && npx vite --port 80 --strictPort
```

## テスト

```sh
npm run test -w nip5d-shell
npm run build -w nip5d-shell   # tsc --noEmit を含む。ルートの build と CI には入っていない
```

ユニットテストでは、以下を確かめています。

- 確認付き signer：拒否したら nosskey に届かないこと、暗号文らしい内容を拒否すること、publishEncrypted でも kind 3 / 5 / 10002 などのイベントが確認なしに署名されないこと。
- napplet の読み込み：sandbox の属性、srcdoc の先頭に CSP が入ること、identity をバイト列から計算すること。
- relay pool の受け渡し。

ブラウザでの通し確認（パスキー作成から各ボタンまで）は、Playwright と CDP の仮想 authenticator（`hasPrf: true`）、ローカルの svelte-app、ローカルの検証用リレーで行いました。

## 今回の対象外

- 公開済み napplet（naddr → マニフェスト署名の検証 → Blossom から取得）の読み込み。`@kehto/nip/5d` の `resolveNapplet` で追加できます。
- 受信した暗号化イベントを shell 側で復号して napplet に渡すこと。NAP-RELAY では shell の MUST ですが、kehto 0.36 には未実装です。
- kehto の許可 UI（`createBrowserApprovalUi` / `ShellAdapter.permissions`）。この PoC は legacy 経路を使うため、`FW-RELAY-NETWORK-LEGACY-001` の警告が 1 回出ます。
- 同意が二重になる問題（shell の確認と nosskey の同意）への対処。
- `nap.nosskey.app` のような専用オリジンへのデプロイ（今は GitHub Pages に同居）。専用オリジンに出すときは、meta CSP では指定できない `frame-ancestors`（クリックジャッキング対策）などを HTTP ヘッダーで付ける必要があります。
- 外部の napplet を読み込むときに必要な追加の防御（`assertNappletHasNoFrame`、resource hint の検査、nested-context lock）。
