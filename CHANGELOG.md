# Changelog

このプロジェクトの主要な変更は本ファイルに記録します。
形式は [Keep a Changelog](https://keepachangelog.com/) に準じ、バージョニングは
[Semantic Versioning](https://semver.org/) に従います。

## [Unreleased]

## [0.3.0] - 2026-12-26

土地利用・土地被覆分類（`lulc`）と盛土検知（`embankment`）、計画停止への対応が主な内容。

### Added

- SDK: 土地利用・土地被覆分類 `client.analyze.lulc(...)` / `client.preview.lulc(...)` を追加（`POST /analyze/lulc`）。Sentinel-2 + Sentinel-1 の 12 ヶ月分の画像から polygon のバウンディングボックスを 15 クラスに分類する。入力は `polygon` + `month`（`YYYY-MM`、偶数月のみ）で、`satellite_id` は省略時 `"sentinel-2"` を補完する
- SDK: 結果が zip のジョブ用に `client.jobs.resultArchive(jobId)` / `client.jobs.waitArchive(jobId, options)` を追加（`GET /jobs/{job_id}/result.zip`、戻り値は `Uint8Array`）
- SDK: 盛土検知 `client.analyze.embankment(...)` / `client.preview.embankment(...)` を追加（`POST /analyze/embankment`、Sentinel-2 版のみ）。入力は `polygon` + `date_start` + `date_end` で、`satellite_id` は省略時 `"sentinel-2"` を補完する。結果は GeoJSON（properties は `area_sqm` / `confidence`）で `client.jobs.wait()` / `result()` で取得する。ALOS-2 版（`before_tif_id` + `after_tif_id`）は SDK にアセットアップロード機能が無いため未対応
- 型: `LulcParams` / `EmbankmentParams` を追加。`AnalysisEndpoint` に `"lulc"` / `"embankment"` を追加
- `lulc` / `embankment` は送信前に `satellite_id` が `"sentinel-2"` 以外、または `orbit_direction` が指定されていると `ValidationError` を送出する。`embankment` は他の入力パターンのパラメータ（`scene_id` / `date` / `date_direction` / `month` / `before_tif_id` / `after_tif_id`）の混入も弾く
- `ApiClient` interface に**オプショナル**メソッド `getJobResultArchive?()` を追加（後方互換。既存の独自実装・テスト用 Fake はそのまま動作する）。未実装の `ApiClient` で `client.jobs.resultArchive()` / `waitArchive()` を呼んだ場合は `SateaisError` を送出する
- 計画停止の応答（503 `MAINTENANCE`）を表す例外 `MaintenanceError` を追加。`SateaisApiError` のサブクラスなので、今の `instanceof SateaisApiError` はそのまま効く。`retryAfter` で `Retry-After` を秒の数で読める（秒と HTTP の日付の両方を受け、無い・読めないときは `undefined`）。投入は、二重の投入を避けるため自動で送り直さない
- 実行元の名乗り `X-SateAIs-Client: sateais-js/<version>` を送る。既定で送るのは Node.js 互換の環境だけで、ブラウザでは送らない。今の API の CORS が許すヘッダは `Authorization` と `Content-Type` だけで、ブラウザで送ると事前の確かめ（preflight）で全部の呼び出しが落ちるため。`new Client({ sendClientHeader: true })` / `false` で選べる

### Changed

- `client.jobs.wait()` は、完了したジョブの `result_path` が zip（`lulc` など）を指す場合、GeoJSON を取りに行かず `SateaisError` を送出して `waitArchive` を案内する（従来は `ResponseParseError` 等の分かりにくいエラーになっていた）
- `jobs.wait` の `intervalMs` の既定を 60 秒から 30 秒に変更。指定した値は今のまま効く
- `jobs.wait` / `jobs.waitArchive` は、計画停止の応答が返ってもジョブを失敗にせず、`Retry-After`（1 時間まで）と `intervalMs` の大きいほう（1 秒以上）だけ待って続ける。`timeoutMs` は守る。ほかの 5xx は今のまま例外になる
- `ResponseParseError` を、結果の zip を取ったときに 2xx でも中身が zip でない場合にも送出する

### Fixed

- `jobs.wait` に約 24.8 日を超える `intervalMs` を渡すと、`setTimeout` の上限を超えて休まず打ち続けていた。上限までの長さに収める
- ブラウザと、ブラウザの Worker の形をした環境（Cloudflare Workers など）では `User-Agent` を付けない。今の API の CORS が許すヘッダに無く、`User-Agent` を実際に送るブラウザでは preflight で落ちうるため

## [0.2.1-rc.0] - 2026-12-08

公開の仕組みの確かめのためのプレリリース（dist-tag `rc`）。SDK の中身は 0.2.0 と同じ。

### Changed

- npm への公開を、トークン（`NPM_TOKEN`）から trusted publishing（GitHub の OIDC）に替えた。確かめの job は公開の権利を持たず、公開する版があるときだけ、公開の job が GitHub の `npm` 環境の承認のあとに tarball を出す。provenance は自動で付く

## [0.2.0] - 2026-09-02

投入前プレビュー対応。後方互換のマイナーリリース（既存 API に破壊的変更なし）。

### Added

- SDK: 投入前プレビュー `client.preview.<name>(...)` を追加（ship / oilslick / newbuilding / disappearbuilding / timeseries の 5 種、`POST /analyze/{endpoint}/preview`）。検出メソッドと同パラメータで、ジョブを投入せずに消費クレジットの見積もり・残高・AOI カバレッジを取得する。アクセス形は Python SDK 準拠の facade 形 `client.preview.<name>(...)`
- 型: `PreviewResponse` / `PreviewCredits` / `Coverage` / `CoverageMethod` / `SceneWarning` を追加
- `ApiClient` interface に**オプショナル**メソッド `previewAnalysis?()` を追加（後方互換。既存の独自実装・テスト用 Fake はそのまま動作する）。`previewAnalysis` 未実装の `ApiClient` で `client.preview.<name>()` を呼んだ場合は `SateaisError` を送出する

## [0.1.0] - 2026-07-13

`@sateais/sdk` の初回安定版。npm dist-tag は `latest`（`npm i @sateais/sdk`）。
内容はプレリリース `0.1.0-rc.0` / `0.1.0-rc.1` / `0.1.0-rc.2` を集約したもので、
rc.2 からの機能差分は無い。

### Added

- SDK: `Client` ファサードと検出メソッド5種（ship / oilslick / newbuilding / disappearbuilding / timeseries）。アクセス形は Python SDK 準拠の facade 形 `client.analyze.<name>(...)`
- SDK: ジョブ管理（`jobs.status` / `jobs.result` / `jobs.wait`）
- 環境変数 `SATEAIS_API_KEY` 対応（`apiKey` 引数 > 環境変数 の優先解決）
- タイムアウト（`AbortController`）、非有限値（`NaN` / `Infinity`）を `null` に落とす安全パース
- HTTP リクエストに `User-Agent: sateais-js/<version>` ヘッダを付与（`sateais-py` と命名を揃える）
- ESM + CommonJS デュアル出力、型定義（`.d.ts`）同梱、ランタイム依存ゼロ（標準 `fetch`）
- 例外階層: `SateaisError` → `SateaisApiError` 系（`AuthenticationError` / `ValidationError` / `InsufficientCreditsError` / `NotFoundError` / `RateLimitError`）/ `JobFailedError` / `JobTimeoutError` / `ResponseParseError`
- `ResponseParseError`（`SateaisError` 直下）: 2xx 応答のボディが JSON でない場合に送出する。transport / パース層の問題を API 同期エラー（`SateaisApiError`）から分離した
- CI/CD（GitHub Actions）: feature PR で型 / Lint / Format / ビルド / テスト / pack 同梱検証（Node 18・20・24 マトリクス）
- `develop` マージ時に使い捨て Verdaccio へ publish → install → ESM/CJS/型解決スモークでパッケージング不整合を検出
- `main` マージ時に npm へ正式公開（再公開ガード・dist-tag 自動判定・provenance・`v<version>` タグ自動付与）
- Lint / Format に Biome を導入

### Fixed

以下はプレリリース期間中（rc.0 → rc.2）に修正した不具合。安定版から使い始める場合、影響は無い。

- **`parseJsonSafe` が文字列値を破壊する問題を修正。** 旧実装の全文 `replace(/:\s*NaN\b/g, ": null")` は文字列リテラル内の `: NaN` も書き換え、`{"note":"result: NaN"}` のような正当な値を破損させていた。文字列リテラルの外側のみを対象にするスキャナに置き換えた
- **非有限値の救済範囲を拡大。** 配列要素（`[NaN, ...]`）および `Infinity` / `-Infinity` を `null` 置換するようにした（旧実装はオブジェクトのプロパティ値の `NaN` のみ対象）
- **`timeoutMs: 0` / 負値が即時 abort になる問題を修正。** 正の有限値のときだけタイムアウトを張り、`0` / 負値 / 非有限値は無効化として扱う
- **`jobs.wait` が終端外ステータスで回り続ける問題を修正。** `pending` / `processing` 以外（`cancelled` / `expired` や未知ステータス）は終端とみなし `JobFailedError` を送出してポーリングを止める。既定 `timeoutMs` 無制限でのハングを防ぐ
- **`JobFailedError.errorMessage` が `undefined` になりうる問題を修正。** `?? null` を付け型定義（`string | null`）と揃えた
- **`jobs.wait` のタイムアウト境界を修正。** スリープ前の先読み判定（`elapsed + intervalMs >= timeoutMs`）をやめ、デッドラインを超えない範囲でスリープするようにした。`timeoutMs == intervalMs` でも境界で完了するジョブを拾える
- **タイムアウト判定を `error.name === "AbortError"` ベースに変更。** `instanceof DOMException` 依存をやめ、abort 拒否が `DOMException` でないランタイム（一部の undici / polyfill 構成）でも「timed out」と分類されるようにした
- **2xx + 空 / 不正ボディの扱いを修正。** `204` / `205` / 空ボディは正常な空応答として `undefined` を返す。非 JSON は誤解を招く `HTTP_200` ではなく `ResponseParseError` で送出する
- **エラー envelope の `code` を `String` 正規化。** API が数値コードを返しても `SateaisApiError.code` の型契約（`string`）を破らないようにした（`message` も同様に正規化）
- **ボディの無い GET に `Content-Type` を付けないようにした。** `Content-Type: application/json` はボディを送る POST にのみ付与する（厳格な WAF / プロキシが GET を弾く可能性への対処）
- README の相対リンク（`./docs/...` / `./CHANGELOG.md` / `./LICENSE` 等）を絶対 GitHub URL 化し、npm パッケージページでリンク切れになる問題を修正
- `package.json` に `repository` / `homepage` / `bugs` を追加（npm のリンク書き換え・リポジトリ表示が有効化される）

### Documentation

- README / JSDoc に検出エンドポイントの面積上限（newbuilding / disappearbuilding は最大 30000km²、timeseries は最大 50km²）と timeseries の日付範囲上限（3 年以内）を明記（api-orchestrator の契約値に準拠）
