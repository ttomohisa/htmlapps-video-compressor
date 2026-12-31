# Local Video Compressor

[![GitHub Pages](https://github.com/ttomohisa/htmlapps-video-compressor/actions/workflows/deploy-pages.yml/badge.svg)](https://github.com/ttomohisa/htmlapps-video-compressor/actions/workflows/deploy-pages.yml)
[![License: GPL-3.0-or-later](https://img.shields.io/badge/License-GPL--3.0--or--later-blue.svg)](LICENSE)
[![Single HTML](https://img.shields.io/badge/distribution-single%20HTML-0ea5e9)](https://ttomohisa.github.io/htmlapps-video-compressor/)

[English README](README.md)

動画をアップロードせず、ブラウザ内だけで圧縮する単一HTMLアプリです。互換性を優先する **H.264 / AAC の MP4** と、より小さいファイルを狙う **VP9 / Opus の WebM** を選べます。FFmpegエンジンは [`htmlapps-ffmpeg-wasm-builder`](https://github.com/ttomohisa/htmlapps-ffmpeg-wasm-builder) が生成する、Single-thread版とMulti-thread版を持つFFmpeg 9 compact WebAssemblyを使用します。

どちらの版でも通常は、単一スレッドのエンジンでファイル情報を読み取ります。高速版は選び直すたびに共有メモリを確保せずに済むよう、このエンジンも同梱しています。HTMLの容量は約2.8 MB増えます。高速版では通常、複数のスレッドで圧縮します。Windows版・Linux版のWebKitでは、中止後の再開も安定して行えるよう、動画を選ぶ前に標準モードの案内を表示し、単一スレッドで圧縮します。処理に時間がかかる場合があります。Windows版のWebKitで小さな動画を続けて選ぶときは、読み取り用のWorkerを短時間だけ再利用します。動画ごとに新しい環境で処理します。高速版の起動には引き続きCOOP、COEPとSharedArrayBufferが必要です。

動画の読み取りや圧縮の開始から10秒以内に特定のWebAssembly実行エラーが起きた場合は、その処理を同じ設定で一度だけやり直します。別の動画を選ぶと、前の処理は中止されます。圧縮の再試行中は画面にお知らせを表示します。再試行中も中止できます。Windows版WebKitでは、読み直しても動画情報を取得できなかった場合、ブラウザ内にあるデータから情報を補います。32 MiB以下の一部のMP4とWebMが対象です。

Linux版WebKitで動画を続けて選んでも安定して情報を表示できるよう、32 MiB以下の一部のWebMでは、ブラウザ内のデータから直接情報を読み取ります。フレーム間隔が一定で、映像の大きさと長さがプレビューと一致する場合に使います。それ以外の動画の読み取りや、圧縮・保存の方法はこれまでどおりです。

![アプリ画面](docs/preview.png)

## 🚀 デモ

- [標準版 / Single-thread（GitHub Pages）](https://ttomohisa.github.io/htmlapps-video-compressor/)
- [高速版 / Multi-thread（GitHub Pages）](https://ttomohisa.github.io/htmlapps-video-compressor/mt/)

高速版は初回起動時に分離設定のためページが一度自動更新される場合があります。GitHub Pagesの `/mt/` に限り、同じ配信元のService Workerを利用します。

> 埋め込みWebAssemblyのコンパイルには `'wasm-unsafe-eval'` を使用し、fetchやWebSocketなどによる通信は `connect-src 'none'` で遮断します。PagesのMulti-thread版では、同一配信元のスクリプトを読み込む権限を別途指定し、分離用の補助スクリプトを読み込みます。

## 主な機能

- H.264 / AAC / MP4：再生互換性とブラウザ内エンコード速度を優先
- VP9 / Opus / WebM：処理時間が長くなっても容量を小さくしたい場合向け
- 元動画の映像パケットを実際に解析して平均映像ビットレートを測定し、出力設定には動画に合わせたおすすめビットレートを初期設定
- MP4/MOVのDisplay Matrixによる回転を実画素へ適用し、縦向き・回転付き動画の向きを維持
- 解像度変更（縦横比維持・アップスケールなし）
- 出力フレームレート、圧縮速度、音声ビットレート
- オーディオ削除
- 選択した出力ビットレートと動画時間から圧縮後サイズを概算
- 32 MiB以下の動画は選択時にメモリへ読み込み、MEMFSで処理。より大きな動画や選択時に読み込めなかった動画は、WORKERFSで必要な部分を参照
- 保存したHTMLでブラウザが動画を開けても、圧縮処理からファイルを読み取れない場合があります。この場合は128 MiBまで、画面側で読み込んで処理に渡します。それより大きな動画で案内が表示された場合は、Web版か別のブラウザをお試しください。動画は端末内で処理します。
- 映像ビットレートの解析完了を待たずに圧縮可能。現在の設定を使い、解析は安全に中断
- 書き出し欄で10・25・50 MBを選ぶか、目標ファイルサイズを直接入力すると、音声トラックの有無と動画の長さに合わせて映像ビットレートを自動調整。圧縮後に上限との差を表示します。
- 再圧縮を中止した場合や失敗した場合も、直前の結果をプレビュー・保存できます。スマートフォンの下部ボタンは圧縮完了後に「保存」に切り替わります。
- 圧縮中の進捗、ログ、キャンセル
- 圧縮後のプレビュー・保存・共有
- 次回の出力ファイル名を編集し、形式に応じて `.mp4` / `.webm` を自動付与
- 圧縮結果のファイル名を保存・共有前に変更可能（再圧縮せず、実際の形式を保持）
- 日本語 / English
- 動画データはブラウザ内だけで処理（GitHub PagesのMulti-thread版は起動時に同一originの補助スクリプトを読み込みます）
- PC / スマートフォン向けレスポンシブUI
- スマートフォンでは「動画・設定・見積・圧縮」の下部固定アクションで主要操作へすぐ移動

## FFmpeg WASMの取り込み方

リポジトリに含まれる2つの配布用HTMLには、それぞれのエンジンが埋め込まれています。再ビルド時は `dependencies.json` で固定したFFmpeg WASM BuilderのReleaseからSingle-thread版とMulti-thread版のZIPを取得します。それぞれを `SHA256SUMS.txt` で検証して、対応するHTMLに `ffmpeg.js` と `ffmpeg.wasm` を埋め込みます。

現在の固定バージョン:

```json
"version": "1.10.3"
```

Builder v1.10.3ではMP4の最終フレームの時間を修正し、「元のまま」の可変フレーム時刻を保持します。Builder v1.6.0の `video-compressor` profileでは、libvpx VP9、Opus、元動画のストリーム解析、回転補正、WORKERFS入力を追加しています。ブラウザ実行時にはGitHub Releaseへアクセスしません。

## ビルド

Windowsで次を実行します。

```text
build-standalone.bat
```

初回は固定Releaseをダウンロードします。2回目以降は検証済みキャッシュを再利用します。

生成物:

```text
dist/
├─ index.html
├─ index.self-extract.html
├─ index.mt.html
├─ index.mt.self-extract.html
├─ dependency-manifest.json
├─ dependency-manifest.mt.json
├─ self-extract-manifest.json
├─ self-extract-manifest.mt.json
└─ .nojekyll

video-compressor.html      # dist/index.html と同内容
video-compressor.mt.html   # dist/index.mt.html と同内容
```

通常版だけ生成する場合:

```powershell
.\build-standalone.ps1 -SkipSelfExtract
```

キャッシュを使わず再取得する場合:

```powershell
.\build-standalone.ps1 -ForceDownload
```

Builderの変更をローカルで確認する場合は、Builder側で両方のスレッド構成の `video-compressor` をビルドし、`single-thread` と `multi-thread` を含む親ディレクトリを指定します。

```text
build-with-local-ffmpeg.bat ..\htmlapps-ffmpeg-wasm-builder\dist\video-compressor
```

このローカル統合ビルドは開発確認用です。正式な配布HTMLは従来どおりGitHub Releaseのassetと `SHA256SUMS.txt` を検証して生成します。

## FFmpegを更新する

Builder側で新しいReleaseが出たら、次のように更新します。

```text
update-ffmpeg.bat 1.10.3
```

`dependencies.json` のバージョンを更新し、新しいReleaseの取得・SHA-256検証・単一HTML再ビルドまで実行します。FFmpeg更新後は必ず生成HTMLで実動画の圧縮確認も行います。

## 使い方

1. 動画をドロップまたは選択します。
2. 基本情報と入力の準備ができれば、映像ビットレートの解析完了を待たずに圧縮できます。解析が終われば元動画の実測値が表示され、おすすめ値も更新される場合があります。
3. 「H.264 / MP4」または「VP9 / WebM」を選びます。
4. 添付容量などに上限がある場合は、「目標ファイルサイズ」で10・25・50 MBのいずれかを選ぶか、任意の値を入力します。目標に合わせて映像ビットレートが自動調整されます。「解除」を押すと手動で設定できます。「詳細設定」では解像度、フレームレート、圧縮速度、音声、保存ファイル名も変更できます。
5. 「圧縮する」を押します。スマートフォンでは下部の「圧縮」も使えます。解析中でも、その時点で表示されている設定で圧縮できます。
6. 「元動画」と「圧縮後」を切り替えて画質を確認します。結果には実際のサイズと、目標を指定した場合は目標との差が表示されます。「保存」または「共有」を押してください。同じ動画で設定を試し直す場合は「設定を変更」から「この設定で再圧縮」を選びます。

圧縮開始から10秒を過ぎていても、一時的なエラーで中断したときは「もう一度圧縮」を選べます。設定を変えてから同じ動画でやり直すこともできます。スマートフォンでは、前回の圧縮結果があるときに画面下部に「もう一度圧縮」と「前回を保存」が並びます。

ブラウザでダウンロードの完了を確認するまで、結果を開いたままにしてください。ダウンロードが中断したときは、圧縮し直さずにもう一度「保存」を押せます。

初期値はH.264 / MP4です。一般にブラウザ内でのエンコードが速く再生互換性も高いためです。VP9 / WebMは、処理時間よりファイル容量を優先するときに選ぶ想定です。

## プライバシーとオフライン設計

- CSPの `connect-src 'none'` で実行時通信を禁止
- 外部CDN、解析、広告、外部フォントなし
- 選択動画と圧縮結果を永続保存しない
- `ffmpeg.js` と `ffmpeg.wasm` を単一HTMLへ内包
- FFmpeg処理は専用Workerで実行
- 選択時に読み込んだ動画はメモリ内に一時保持し、選択した動画を削除するか、別の動画に切り替えたときに解放
- WASMバイトを `instantiateWasm` へ直接渡し、`file://` でもWASMのURL解決を不要にする
- Workerソースも1つのBlobへまとめ、ネストした `importScripts()` を使わない
- Single-thread版はSharedArrayBuffer / COOP / COEP不要。Multi-thread版にはSharedArrayBufferとcross-origin isolationが必要

詳細は [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) と [VERIFY_OFFLINE.md](VERIFY_OFFLINE.md) を参照してください。

## 開発

主なファイル:

- `dependencies.json`: FFmpeg WASM Builderの固定バージョンとRelease asset定義
- `src/index.template.html`: UIとアプリ本体
- `build-standalone.ps1`: Release取得、checksum検証、単一HTML生成
- `build-with-local-ffmpeg.bat`: Builderのローカル生成物を直接使う開発確認用ビルド
- `update-ffmpeg.bat`: Builderバージョン更新用
- `scripts/check-repository.ps1`: ソース・単一HTML・GitHub Pages配信構成まで検証
- `scripts/prepare-pages.ps1`: STとMTのPages専用配布ディレクトリを生成
- `coi-serviceworker.lock.json`: Pages /mt/限定の補助スクリプトの固定ハッシュ
- `THIRD_PARTY_NOTICES.md`: FFmpeg/x264/libvpx/Opus/Emscriptenの配布情報

```powershell
powershell -ExecutionPolicy Bypass -File scripts/check-repository.ps1
```

## アプリのリリース

配布用HTMLは [GitHub Releases](https://github.com/ttomohisa/htmlapps-video-compressor/releases) から入手できます。たとえば `htmlapps-video-compressor-v1.4.6.html` はダウンロード後に直接開けます。`htmlapps-video-compressor-v1.4.6.mt.html` はクロスオリジン分離を有効にしたホストで使用します。各版に自己展開版の `.self-extract.html` もあります。ZIPには両方のビルド、マニフェスト、ライセンス表記が含まれます。ダウンロードしたファイルは `SHA256SUMS.txt` で検証できます。

リリースするには `app.config.json` の `version` を更新し（今回は `1.4.5` から `1.4.6`）、変更を `main` にマージします。バージョンが変わるpushを受けると、自動検証が通った後、そのpushのコミットにタグ（例：`v1.4.6`）を付けて配布ファイルを公開します。公開に失敗した場合は、GitHub Actionsで同じワークフロー実行を再実行してください。

## ライセンス

このアプリのリポジトリは **GPL-3.0-or-later** です。内包する `htmlapps-ffmpeg-wasm-builder` のFFmpeg/x264/libvpx/Opusコアは、GPLのx264をリンクするため **GPL-2.0-or-later** として配布されます。libvpxとOpusの個別ライセンス・特許許諾情報もBuilderのRelease bundleに含めます。

生成HTMLのヘルプ画面にも、使用中のBuilderバージョンと対応ソースへのリンクを表示します。詳細は [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) を参照してください。

## 入力切り替えの回帰テスト

PowerShellに加えてNode.js 22以降を用意してください。`node scripts/test-source-lifecycle.cjs` でテンプレートのテストを実行できます。HTMLのパスを引数に渡すと通常版の生成物も確認できます。`scripts/check-repository.ps1` はテンプレートを検査し、両方のスレッド構成をビルドして、生成HTMLのテストと各ルート配布HTMLとの一致確認を行います。テンプレートを変更したら `build-standalone.ps1` で配布HTMLを再生成してください。

プルリクエストではWindows上でPlaywright 1.58.2と付属のWebKitを使い、`node --test tests/webkit-compression.cjs` も実行します。手元で試す場合はビルド後にこのテスト用ツールを別途インストールしてください。クロスオリジン分離を有効にしたローカルサーバーでMT版を開き、スマホ幅の2種類の選択ボタンから回転情報付きのMP4を読み込んで、保存した動画を検査します。iPhone実機やOSの共有画面は対象外です。

実際のアプリスクリプトを使い、DOM・動画イベント・Worker通信・タイマー・埋め込みコア準備だけをテスト用に制御します。架空の小さなファイル情報と出力バイト列で、入力の切り替え・削除、古いコールバック、キャンセル直後の再試行、リソース解放、H.264/VP9の引数と出力名を確認します。動画のデコードやWASM実行は行いません。ブラウザー、実動画、オフライン、保存・共有、モバイルの手動確認は `VERIFY_OFFLINE.md` に従って別途行ってください。

## Single-thread版とMulti-thread版

通常のビルドは両方を生成します。`dist/index.html` / `video-compressor.html` は、保存したファイルを直接開けるSingle-thread版です。`dist/index.mt.html` / `video-compressor.mt.html` は、HTTP(S)、COOP `same-origin`、COEP `require-corp` とSharedArrayBufferが必要なMulti-thread版です。どちらもMP4・WebMへ出力できます。自己展開版と依存関係マニフェストも版ごとに生成します。

Browser Kitty本番ではMulti-thread単一HTMLに対応するCOOP / COEPヘッダーを動画圧縮ページだけで提供します。GitHub Pagesでは `/` が標準版、[`/mt/`](https://ttomohisa.github.io/htmlapps-video-compressor/mt/) がMulti-thread版です。GitHub Pagesは必要なヘッダーを個別指定できないため、`/mt/` 専用HTMLのみ、同一originの `coi-serviceworker` でレスポンスヘッダーを補います。元の `dist/index.mt.html` / `video-compressor.mt.html` は外部スクリプト不要の単一HTMLのままです。

Pages版の補助スクリプトは `/mt/` の範囲内に限定し、ユーザー動画を送信しません。Pages版Multi-threadだけCSPへ `script-src 'self'` と `worker-src 'self'` を追加して補助スクリプトを許可します。`connect-src 'none'` は維持します。ブラウザがService Workerに対応していない場合はMulti-threadが動かない理由を表示し、Single-threadへ黙って切り替えません。実装とライセンスは [ST / MT配信仕様](docs/MULTITHREAD.md) を参照してください。

## バージョンとライセンス

ヘルプの「アプリ情報」で、このファイルの版、生成日時（UTC）、本体のライセンス全文とソースコードの入手先を確認できます。画面幅が820px以下のときも同じ場所から開けます。「バージョン情報をコピー」に含まれるのは公開ビルド情報だけです。入力内容やファイル名は含みません。同梱ソフトウェア・素材の利用条件は、各項目の原文と帰属表示をご確認ください。
