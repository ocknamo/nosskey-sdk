// Nosskey（nosskey-iframe 経由）でログインできるアプリの一覧。紹介画面（AppsScreen）で表示する。
// アプリ名は固有名なので翻訳しない。説明文は `$i18n.t.apps.descriptions[descriptionKey]` で引く。
import CombineIcon from '../../assets/apps/combine.png';
import EhagakiIcon from '../../assets/apps/ehagaki.png';
import HyugaPuzzleIcon from '../../assets/apps/hyuga-puzzle.png';
import NosqueradeIcon from '../../assets/apps/nosquerade.png';
import NostrAdventTreeIcon from '../../assets/apps/nostr-advent-tree.png';
import ShowstrIcon from '../../assets/apps/showstr.png';
import TentacleIcon from '../../assets/apps/tentacle.png';
import XIsDownIcon from '../../assets/apps/x-is-down.svg';
import YakitofuIcon from '../../assets/apps/yakitofu.png';
import type { TranslationData } from '../../i18n/translations/types.js';

export type AppDescriptionKey = keyof TranslationData['apps']['descriptions'];

export interface NosskeyApp {
  id: string;
  name: string;
  url: string;
  // ソースコードの公開リポジトリ。あればカードに GitHub アイコンのリンクを出す。
  repositoryUrl?: string;
  // 作者の Nostr プロフィール（njump など）。あればカードに Nostr アイコンのリンクを出す。
  // repositoryUrl と authorUrl は少なくとも一方を設定し、両方あれば両方表示する（nosskey-apps.spec.ts で検証）。
  authorUrl?: string;
  icon: string;
  descriptionKey: AppDescriptionKey;
}

// Showstr とひゅうが絵合わせパズルの作者（ひゅうが霄）の Nostr プロフィール
const HYUGA_SHO_PROFILE_URL =
  'https://njump.to/npub1xgcsn9lkkdake4stk9dz36dpfwkam7lssad8mcjvdyfr5rq7vnxqq2sgy4';

export const NOSSKEY_APPS: readonly NosskeyApp[] = [
  {
    id: 'combine',
    name: 'combine',
    url: 'https://ocknamo.github.io/combine/',
    repositoryUrl: 'https://github.com/ocknamo/combine',
    icon: CombineIcon,
    descriptionKey: 'combine',
  },
  {
    id: 'yakitofu',
    name: 'Yakitofu',
    url: 'https://yakitofu.org/',
    repositoryUrl: 'https://github.com/ocknamo/yakitofu',
    icon: YakitofuIcon,
    descriptionKey: 'yakitofu',
  },
  {
    id: 'x-is-down',
    name: 'X落ちてる速報',
    url: 'https://ocknamo.github.io/x-is-down/',
    repositoryUrl: 'https://github.com/ocknamo/x-is-down',
    icon: XIsDownIcon,
    descriptionKey: 'xIsDown',
  },
  {
    id: 'nosquerade',
    name: 'nosquerade',
    url: 'https://nosquerade.haniwar.com/',
    authorUrl:
      'https://njump.to/nprofile1qqs0pz5nwppytqqa0e0xxalc0r5u863dlhm5r8wgnm709dwh5hmz0kgprdmhxue69uhhyetvv9uj66ns9e5xzmnfwashytnrdakj7qgcwaehxw309ahx7um5wghxjar5v9hx6mewd4jkutcppemhxue69uhhjctzw5hx6ef0ujmqjx',
    icon: NosqueradeIcon,
    descriptionKey: 'nosquerade',
  },
  {
    id: 'ehagaki',
    name: 'eHagaki',
    url: 'https://lokuyow.github.io/ehagaki/',
    repositoryUrl: 'https://github.com/Lokuyow/ehagaki',
    icon: EhagakiIcon,
    descriptionKey: 'ehagaki',
  },
  {
    id: 'nostr-advent-tree',
    name: 'Nostr Advent Tree 2026',
    url: 'https://petansayu.github.io/nostr-advent-tree/2026/',
    repositoryUrl: 'https://github.com/petansayu/nostr-advent-tree',
    icon: NostrAdventTreeIcon,
    descriptionKey: 'nostrAdventTree',
  },
  {
    id: 'showstr',
    name: 'Showstr',
    url: 'https://showstr.hyuga-app.workers.dev/',
    authorUrl: HYUGA_SHO_PROFILE_URL,
    icon: ShowstrIcon,
    descriptionKey: 'showstr',
  },
  {
    id: 'hyuga-puzzle',
    name: 'ひゅうが絵合わせパズル',
    url: 'https://showhyuga.pages.dev/hyuga-puzzle/',
    authorUrl: HYUGA_SHO_PROFILE_URL,
    icon: HyugaPuzzleIcon,
    descriptionKey: 'hyugaPuzzle',
  },
  {
    id: 'tentacle',
    name: 'Tentacle',
    url: 'https://ikanoasi10.github.io/tentacle/',
    repositoryUrl: 'https://github.com/ikanoasi10/tentacle',
    icon: TentacleIcon,
    descriptionKey: 'tentacle',
  },
];
