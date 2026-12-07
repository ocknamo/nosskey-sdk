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

- stage は外側と同一オリジンなので、`window.parent.__nip5dShell` を直接呼べます。逆に言えば、**同一オリジンの文書なら誰でも signer を借りられ、確認に表示する napplet 名も名乗れます**。そのため、このオリジンに shell と stage 以外のページを置かないことが前提です（「オリジンの前提」の節を参照）。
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
- napplet 1 つあたりの確認待ちは 3 件までで、超えた分は表示せずに拒否します。napplet を破棄すると、その napplet の確認待ちは拒否で終わります。
- `relay.publish` で暗号文らしい content が来た場合は署名しません（NIP-5D の SHOULD NOT。判定はヒューリスティック）。
- napplet に `window.nostr`（NIP-07）は渡しません。napplet には decrypt も提供しません。

## 公開版

`main` にマージされると、Cloudflare Pages が build して専用オリジンに公開します（設定は「デプロイ」の節）。

<https://nap.nosskey.app/>

以前の公開先（`https://ocknamo.github.io/nosskey-sdk/nip5d-shell/`）には、移転の案内だけを残しています（`examples/parent-sample/public/nip5d-shell/index.html`）。以前の公開先で nosskey の同意画面から `ocknamo.github.io` を「常に許可」にした場合は、nosskey の設定（信頼済みオリジン）から外してください。そのままだと、同じオリジンの parent-sample などで、nosskey の同意なしに署名が通ります。

### オリジンの前提

- **このオリジンには shell（`/`）と stage（`/stage`）だけを置きます。** 同一オリジンの文書は、互いの DOM やグローバル（`window.__nip5dShell` を含む）に触れられます。postMessage や MessageChannel に変えても、この境界は変わりません。境界はオリジンそのものです。
- **nosskey の「信頼」はこのオリジン専用です。** nosskey の同意画面には `https://nap.nosskey.app` が出ます。ここで「常に許可」を選ぶと、以後は nosskey の同意が出ず、shell の確認だけが署名前の関門になります。他のページには影響しません。
  - Cloudflare Pages のプレビュー（`<hash>.<project>.pages.dev`）は、それぞれ別のオリジンです。本番の信頼は引き継がれません。
  - 本番のデプロイは `<project>.pages.dev` からも配信されます。pages.dev は nosskey.app と別サイトなので、そこで開くと nosskey の iframe のストレージが分離され、ログイン状態や鍵が見えません。使うのは `nap.nosskey.app` だけにしてください（必要なら Cloudflare の Bulk Redirects で pages.dev から本番ドメインへ転送します）。
  - nosskey の設定で、操作ごとに「常に許可」にしている場合は、オリジンに関係なく同意が省略されます。
  - 復号（decrypt）だけは、常に nosskey の同意が出ます。
- **埋め込みを禁止しています。** shell は `frame-ancestors 'none'`、stage は `frame-ancestors 'self'`（shell からだけ）です（`public/_headers`）。
- **実際のリレーに送信します**（下の「起動」の注意を参照）。

### レスポンスヘッダー（`public/_headers`）

| パス | 主な CSP | 理由 |
|---|---|---|
| `/`（shell） | `script-src 'self'`、`frame-src 'self' https://nosskey.app http://localhost:*`、`frame-ancestors 'none'` | 署名 iframe と stage だけを埋め込む。どこにも埋め込ませない |
| `/stage` | `frame-src 'none'`、`frame-ancestors 'self'` | kehto の要求（`frame-src 'none'`）。shell からだけ埋め込める |

- stage では `script-src` などを絞りません。napplet の srcdoc は stage の CSP を継承するため、絞ると napplet の inline script が動かなくなります。napplet 自身の制限は、kehto が srcdoc の先頭に入れる CSP（`default-src 'none'` など）が担います。
- Cloudflare は一致したルールの同名ヘッダーを結合します。そのため CSP は `/*` に書かず、パスごとに書いています。Pages は `/index.html` を `/` へ、`/stage.html` を `/stage` へリダイレクトし、HTML 本体は pretty URL 側で返します。`.html` 形のルールは念のために同じ値を書いています。
- `public/404.html` を置いています。無いと、Pages は存在しないパスにも `index.html` を返します。そのパスには CSP が付かず、shell を埋め込めてしまいます。
- これらは `src/deploy-headers.spec.ts` で検査しています。
- 署名 iframe の候補にある `http://localhost/#/iframe` はローカル開発用です。

## デプロイ（Cloudflare Pages）

nosskey.app（svelte-app）とは別の Pages プロジェクトにします。Git 連携で、次のように設定します。

| 項目 | 値 |
|---|---|
| リポジトリ / 本番ブランチ | `ocknamo/nosskey-sdk` / `main` |
| Framework preset | None |
| Root directory | （空。リポジトリのルート） |
| Build command | `npm install -g npm@12.2.3 && npm ci && npm run build -w nosskey-sdk && npm run build -w nosskey-iframe && npm run build -w nip5d-shell` |
| Build output directory | `examples/nip5d-shell/dist` |
| 環境変数（Production と Preview の両方） | `NODE_VERSION=22`、`SKIP_DEPENDENCY_INSTALL=1` |
| カスタムドメイン | `nap.nosskey.app` |

- `SKIP_DEPENDENCY_INSTALL=1` は、Pages が build の前に既定の npm で行う依存のインストールを止めるためです。依存は Build command の中で npm 12 の `npm ci` だけで入れます。こうすると、`.npmrc` の `strict-allow-scripts` と `package.json` の `allowScripts` が効きます。Cloudflare の環境変数は Production と Preview で別々なので、両方に設定してください（Preview に無いと、プレビューのビルドでは既定の npm が install script をそのまま実行します）。
- npm のバージョンと install の手順は CI（`.github/workflows/ci.yml`）と同じです。build するのは nip5d-shell と、それが使う nosskey-sdk・nosskey-iframe だけです。
- Web Analytics の自動挿入は有効にしないでください。挿入される beacon は、shell の CSP（`script-src 'self'`）で止まります。
- 必要なら Build watch paths で `examples/nip5d-shell/*`、`packages/*`、`package.json`、`package-lock.json`、`.npmrc` に絞れます。

公開後は、次のパスのステータスとヘッダーを `curl -sI` で確かめてください。

| パス | 期待 |
|---|---|
| `/` | 200。shell の CSP（`frame-ancestors 'none'`）と `X-Frame-Options: DENY` |
| `/index.html`、`/index` | 308 で `/` へ（HTML 本体を返さない） |
| `/stage` | 200。stage の CSP（`frame-ancestors 'self'`）と `X-Frame-Options: SAMEORIGIN` |
| `/stage.html`、`/stage/` | 308 で `/stage` へ（HTML 本体を返さない） |
| 存在しないパス（`/nope` など） | 404 で `404.html` |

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
npm run build -w nip5d-shell   # tsc --noEmit を含む。ルートの build には入っていない（CI では別に実行）
```

ユニットテストでは、以下を確かめています。

- 確認付き signer：拒否したら nosskey に届かないこと、暗号文らしい内容を拒否すること、publishEncrypted でも kind 3 / 5 / 10002 などのイベントが確認なしに署名されないこと。
- napplet の読み込み：sandbox の属性、srcdoc の先頭に CSP が入ること、identity をバイト列から計算すること。
- relay pool の受け渡し。
- 本番のレスポンスヘッダー（`public/_headers`）：shell と stage の `frame-ancestors`、index.html の meta CSP との一致、stage で script-src を絞っていないこと、`404.html` があること。

ブラウザでの通し確認（パスキー作成から各ボタンまで）は、Playwright と CDP の仮想 authenticator（`hasPrf: true`）、ローカルの svelte-app、ローカルの検証用リレーで行いました。

## 今回の対象外

- 公開済み napplet（naddr → マニフェスト署名の検証 → Blossom から取得）の読み込み。`@kehto/nip/5d` の `resolveNapplet` で追加できます。
- 受信した暗号化イベントを shell 側で復号して napplet に渡すこと。NAP-RELAY では shell の MUST ですが、kehto 0.36 には未実装です。
- kehto の許可 UI（`createBrowserApprovalUi` / `ShellAdapter.permissions`）。この PoC は legacy 経路を使うため、`FW-RELAY-NETWORK-LEGACY-001` の警告が 1 回出ます。
- 同意が二重になる問題（shell の確認と nosskey の同意）への対処。
- stage を shell と別のオリジンに分けること。分けると、stage（kehto と napplet の受け口）に問題があっても shell の DOM や signer に直接は触れません。その代わり、`window.__nip5dShell` を MessageChannel などの RPC に置き換える必要があります。
- 外部の napplet を読み込むときに必要な追加の防御（`assertNappletHasNoFrame`、resource hint の検査、nested-context lock）。
