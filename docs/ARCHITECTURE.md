# Architecture

`@sateais/sdk`（JavaScript / TypeScript SDK）の内部構造ドキュメント。

## 設計方針

姉妹リポ [`sateais-py`](https://github.com/spaceshiftinc/sateais-py/tree/v0.1.0) の **軽量 Hexagonal 構成**に倣い、
SDK 規模に対する過剰設計を避けつつ、唯一テストで差し替え価値の高い
HTTP 通信だけを Port（interface）で抽象化しています。

JS 版固有の方針:

- **ランタイム依存ゼロ** — 標準 `fetch` のみを利用（Node.js 18+ / モダンブラウザ）
- **ESM + CommonJS デュアル出力** + `.d.ts` 型定義同梱（`tsup`）
- **CLI は MVP スコープ外**（`sateais-py` は SDK + CLI だが本リポは SDK のみ）

## ファイル構成

```
src/
├── index.ts       # public API の再エクスポート（エントリポイント）
├── types.ts       # AnalysisEndpoint, 検出パラメータ型, JobCreateResponse,
│                  #   JobStatusResponse, GeoJSONResponse
├── errors.ts      # 例外階層
├── http.ts        # ApiClient interface + HttpApiClient（唯一の I/O 抽象境界）
└── client.ts      # Client + Analysis（検出）+ Preview（投入前プレビュー）+ Jobs
```

検出（`client.analyze.ship` など）・投入前プレビュー（`client.preview.ship` など）・
ジョブ操作（`client.jobs`）は `client.ts` に同居させ、`sateais-py` の `_client.py`
（Client + Analyze + Preview + Jobs）に倣ってファイル数を抑えています。

## 依存方向

```
index.ts
    ↓
client.ts                  (delivery — Client ファサード / 検出 / Jobs)
    ↓
http.ts                    (ApiClient interface + HttpApiClient)
    ↓
types.ts , errors.ts       (entities / exceptions, 外部依存なし)
```

ルール:

- `types.ts` / `errors.ts` は外部依存なし（標準のみ）。ここに `fetch` を持ち込まない
- `http.ts` は `fetch`・通信・タイムアウト・エラーマッピングをここに閉じ込める
- `client.ts` / `index.ts` がすべてを結線する composition root

## HTTP クライアントの抽象境界（Port）

唯一の I/O 抽象境界として `ApiClient` interface を切り、テストで差し替え可能にします。

```ts
// http.ts
export interface ApiClient {
  submitAnalysis(
    endpoint: AnalysisEndpoint,
    params: Record<string, unknown>,
  ): Promise<JobCreateResponse>;
  // 後方互換のためオプショナル（publish 後の interface への必須メソッド追加は
  // メジャー以外禁止）。未実装の実装で client.preview を呼ぶと SateaisError
  previewAnalysis?(
    endpoint: AnalysisEndpoint,
    params: Record<string, unknown>,
  ): Promise<PreviewResponse>;
  getJob(jobId: string): Promise<JobStatusResponse>;
  getJobResult(jobId: string): Promise<GeoJSONResponse>;
  // 結果が zip のジョブ（lulc）用。previewAnalysis と同じ理由でオプショナル。
  // 未実装の実装で client.jobs.resultArchive / waitArchive を呼ぶと SateaisError
  getJobResultArchive?(jobId: string): Promise<Uint8Array>;
}
```

`HttpApiClient` が標準 `fetch` を用いた具体実装で、以下を担います:

- Bearer 認証ヘッダ（`Authorization: Bearer <apiKey>`）の付与。`Content-Type: application/json` はボディを送る POST にのみ付与する（GET には付けない）
- 実行元の名乗り（`X-SateAIs-Client: sateais-js/<version>`）の付与。既定では Node.js 互換の環境だけで送る。今の API の CORS が許していないため、ブラウザでは `sendClientHeader: true` を指定したときだけ送る
- タイムアウト（`AbortController`）。`timeoutMs` が正の有限値のときだけ有効で、`0` / 負値 / 非有限値は無効化として扱う。リトライは行わず、各リクエストは単発で送出する
- 非有限値を含むレスポンスの安全パース（文字列リテラルの外側の `NaN` / `Infinity` / `-Infinity` を `null` 置換。配列要素も対象。文字列値は破壊しない。Python 側 `float('nan')` / `float('inf')` 対策）
- エラー envelope（`{ "error": { "code", "message" } }`）→ 例外へのマッピング（`code` は非文字列でも `String` 正規化）
- 2xx でボディが非 JSON の場合（結果アーカイブでは zip でない場合）は `ResponseParseError`（transport / パース層の問題）。JSON では、`204` / `205` / 空ボディは正常な空応答として `undefined` を返す
- 結果アーカイブ（`result.zip`）は JSON パースせず `arrayBuffer()` で読み、`Uint8Array` で返す。成功時のボディの読み方だけを差し替え、認証・タイムアウト・エラー envelope のマッピングは JSON と共通

`Client` は `ApiClient` を受け取って動くため、テストでは Fake 実装を注入できます。

## Port の使い分け

### Port を切ったもの: `ApiClient`

- テスト時に HTTP 通信を完全に排除した Fake で網羅できる
- 将来 gRPC / Mock サーバ / Replay 機構など、別 transport を足す余地が現実的にある

### Port を切らなかったもの

| 機能 | 対処 | 理由 |
| --- | --- | --- |
| タイマー（`setTimeout`） | 直接呼ぶ | テストは Vitest の fake timers で十分 |
| 環境変数（`SATEAIS_API_KEY`） | コンストラクタで読むだけ | テストは引数 `apiKey` で渡せる |

**判断基準**: 「将来差し替える可能性が現実的にあるか？」「テストで困るか？」の両方が
弱い場合は interface を作らず具体実装を使う。

## 検証ロジックの置き場所

検出リクエストの必須パラメータの組合せ検証は、各検出メソッドが submit 直前に行います
（`scene_id` 系か `polygon`+期間 系かの判別）。不正な組合せは送信前に `ValidationError`
として弾きます。

投入前プレビュー（`client.preview.<name>()`）はリクエストボディが投入 API と完全に
同一のため、検証ロジック（`buildSceneBody` / `buildPolygonPeriodBody`）を
`AnalyzeResource` と `PreviewResource` で共有しています。`lulc`（polygon + 基準月）は
`buildLulcBody`、`embankment`（polygon + 期間、Sentinel-2 版）は `buildEmbankmentBody` で
検証します。

解析種別ごとの衛星まわりの性質は `client.ts` の `ENDPOINT_TRAITS` 表にまとめ、
エンドポイント名での分岐を各ビルダーに散らさないようにしています。

| 性質 | 意味 | 該当 |
| --- | --- | --- |
| `fixedSatelliteId` | 衛星が固定。省略時はこの値を補完し、他の値は送信前に `ValidationError` | `lulc` / `embankment`（`"sentinel-2"`） |
| `acceptsOrbitDirection` | `orbit_direction` を受け付けるか。`false` で指定されると `ValidationError` | Sentinel-1 系のみ `true` |

`fixedSatelliteId` が無い種別は既定の `"sentinel-1"` を補完し、`satellite_id` の値は
API 側の検証に任せます（従来どおり）。`embankment` は加えて、他の入力パターンの
パラメータ（`scene_id` / `date` / `month` や ALOS-2 版の `before_tif_id` / `after_tif_id`）
が混ざると `ValidationError` にします（ALOS-2 版は SDK にアセットアップロード機能が
無いため未対応）。

## 結果形式（GeoJSON / zip）

結果は既定で GeoJSON（`jobs.result` / `jobs.wait`）で、`lulc` のみ zip
（`jobs.resultArchive` / `jobs.waitArchive`）です。`wait` の戻り値型を変えると
破壊的変更になるため、形式ごとにメソッドを分けています。ポーリングと結果の取得は
共通の `waitAndCollect` で行い（取得の直前に計画停止が始まっても、待って取り直すため）、
取り方だけを各メソッドが渡します。完了時の `result_path` の拡張子が要求と食い違う場合は
結果を取りに行かず `SateaisError` で正しいメソッドを案内します（`result_path` が無い
場合は要求どおりの形式で取得する）。

## 公開境界

`src/index.ts` から export しているものはすべて public。詳細は同ファイルの export 文を参照。

エントリポイントから export していないモジュール（`http.ts` など）は内部実装で、
直接 import するのは「準 public」扱い（メジャーバージョン以外で変更しない努力はする）。

## 新しいエンドポイントを追加する

1. `types.ts` の `AnalysisEndpoint` 型に値を追加し、対応する検出パラメータ型を定義
   （結果が GeoJSON でない場合は `jobs.resultArchive` / `waitArchive` で取得できるか確認）
2. リクエストボディの検証ルール（必須パラメータの組合せ）が既存パターンで賄えるか確認
3. `client.ts` の `AnalyzeResource` に検出メソッド（`client.analyze.<name>()`）を追加
4. `client.ts` の `PreviewResource` にも同名メソッド（`client.preview.<name>()`）を追加
   （preview は analyze と同名・同パラメータが公開契約。片方だけの追加は不可）
5. `types` の検証テスト（analyze / preview 共通の `describe.each`）と
   `client.analyze.<name>()` / `client.preview.<name>()` テストを追加
6. README（日英）の検出メソッド表を更新

## HTTP レスポンス形式が変わった場合

`http.ts` のレスポンスパース / エラーマッピング箇所のみ更新。他のファイルは触らない。

## 新しいエラーコードを追加する場合

1. `errors.ts` に新例外クラスを追加（基底 `SateaisError`、HTTP 由来は `SateaisApiError` を継承）
2. `http.ts` の HTTP ステータス → 例外マッピングに追加
3. `index.ts` の export に追加
4. HTTP テストのパラメータに追加

## 例外階層

```
SateaisError                         （基底）
├── SateaisApiError                  （HTTP エラー: status / code / message）
│   ├── AuthenticationError          （401 / 403、API キー未解決）
│   ├── ValidationError              （400）
│   ├── InsufficientCreditsError     （402）
│   ├── NotFoundError                （404 / 410）
│   ├── RateLimitError               （429）
│   └── MaintenanceError             （503 MAINTENANCE: retryAfter）
├── ResponseParseError               （2xx 応答ボディが JSON / zip でない: status）
├── JobFailedError                   （wait() 中に failed / 終端外ステータス: errorCode / errorMessage）
└── JobTimeoutError                  （wait() タイムアウト）
```

## テスト構成

実 API へはアクセスせず、`fetch` モック中心のユニットテスト（Vitest）。

```
tests/
├── http.test.ts        # HttpApiClient（fetch モック: ヘッダ / タイムアウト /
│                        #   NaN パース / エラーマッピング / 単発リクエスト）
├── client.test.ts      # Client / 検出メソッド / Jobs（ApiClient Fake 注入、fake timers）
├── maintenance.test.ts # 計画停止の応答（503 MAINTENANCE）の見分けと jobs.wait
└── types.test.ts       # 検出パラメータの検証（任意で tsd / expectTypeOf の型テスト）
```

対応関係:

| 変更対象 | テストファイル |
| --- | --- |
| HTTP 通信 / エラーマッピング | `tests/http.test.ts` |
| Client / 検出 / Jobs | `tests/client.test.ts` |
| 検出パラメータの検証 / 型 | `tests/types.test.ts` |

## API リファレンス

全 public API には Google Style の日本語 TSDoc を付与し、型定義（`.d.ts`）と同梱して
配布する。利用者はエディタの補完・ホバーで参照でき、追加の `@types/*` は不要。

> 静的サイトとしての SDK API リファレンス生成（TypeDoc 等）は現状未導入。導入する場合も
> 型定義同梱を前提とし、`sateais-py` のような外部ドキュメントサイト専用構成は採らない。

なお、バックエンドの REST API 仕様は [docs.spcsft.com](https://docs.spcsft.com/) を参照（SDK の
API リファレンスとは別物）。
