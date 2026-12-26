/**
 * `client.ts`（Client / 検出リソース / JobsResource）のユニットテスト
 *
 * 検出メソッドのボディ生成は Fake な {@link ApiClient} を注入して検証し、
 * HTTP 配線（baseUrl・Bearer・apiKey 解決）はグローバル `fetch` をモックして検証する。
 * `jobs.wait` のポーリングは Vitest の fake timers で制御する。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "../src/client";
import {
  AuthenticationError,
  JobFailedError,
  JobTimeoutError,
  SateaisError,
} from "../src/errors";
import type { ApiClient } from "../src/http";
import type {
  GeoJSONResponse,
  JobCreateResponse,
  JobStatus,
  JobStatusResponse,
} from "../src/types";
import { FakeApiClient, makePreviewResponse, makeResponse } from "./helpers";

/** ジョブステータスレスポンスのファクトリ */
const jobStatus = (
  status: JobStatus,
  extra: Partial<JobStatusResponse> = {},
): JobStatusResponse => ({
  job_id: "j1",
  status,
  created_at: "2026-01-01T00:00:00Z",
  completed_at: null,
  result_path: null,
  error_code: null,
  error_message: null,
  error: null,
  ...extra,
});

const JOB_CREATE: JobCreateResponse = {
  job_id: "j1",
  status: "pending",
  created_at: "2026-01-01T00:00:00Z",
  completed_at: null,
  result_path: null,
  error: null,
};

const GEOJSON: GeoJSONResponse = { type: "FeatureCollection", features: [] };

/** zip ファイル先頭のマジックナンバー（`PK\x03\x04`） */
const ZIP_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);

/** lulc の検出パラメータ */
const LULC_PARAMS = {
  polygon: "POLYGON((136.27 36.23,136.37 36.23,136.37 36.33,136.27 36.23))",
  month: "2026-08",
};

/** embankment（Sentinel-2 版）の検出パラメータ */
const EMBANKMENT_PARAMS = {
  polygon:
    "POLYGON((136.85 35.10,136.95 35.10,136.95 35.18,136.85 35.18,136.85 35.10))",
  date_start: "2025-05-01",
  date_end: "2026-05-01",
};

const PREVIEW = makePreviewResponse();

/** @types/node に依存せず process.env を参照する（src と同じ方針） */
const processEnv = (
  globalThis as unknown as {
    process: { env: Record<string, string | undefined> };
  }
).process.env;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Client: HTTP 配線（fetch モック）", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue(makeResponse(200, "{}"));
  });

  it("baseUrl の既定値が使われる", async () => {
    const client = new Client({
      apiKey: "k",
      fetch: fetchMock as unknown as typeof fetch,
    });
    await client.jobs.status("j1");
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://api.spcsft.com/api/v1/jobs/j1",
    );
  });

  it("baseUrl の上書きが効き、末尾スラッシュは除去される", async () => {
    const client = new Client({
      apiKey: "k",
      baseUrl: "https://custom.test/v9/",
      fetch: fetchMock as unknown as typeof fetch,
    });
    await client.jobs.status("j1");
    expect(fetchMock.mock.calls[0][0]).toBe("https://custom.test/v9/jobs/j1");
  });

  it("Bearer ヘッダに apiKey が載る", async () => {
    const client = new Client({
      apiKey: "sk_live_xyz",
      fetch: fetchMock as unknown as typeof fetch,
    });
    await client.jobs.status("j1");
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(
      "Bearer sk_live_xyz",
    );
  });
});

describe("Client: apiKey の解決", () => {
  const ENV_KEY = "SATEAIS_API_KEY";
  let original: string | undefined;

  beforeEach(() => {
    original = processEnv[ENV_KEY];
    delete processEnv[ENV_KEY];
  });
  afterEach(() => {
    if (original === undefined) delete processEnv[ENV_KEY];
    else processEnv[ENV_KEY] = original;
  });

  it("apiKey も環境変数も無いと AuthenticationError", () => {
    expect(() => new Client()).toThrow(AuthenticationError);
  });

  it("環境変数 SATEAIS_API_KEY から解決される", async () => {
    processEnv[ENV_KEY] = "env_key";
    const fetchMock = vi.fn().mockResolvedValue(makeResponse(200, "{}"));
    const client = new Client({ fetch: fetchMock as unknown as typeof fetch });
    await client.jobs.status("j1");
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(
      "Bearer env_key",
    );
  });

  it("引数 apiKey が環境変数より優先される", async () => {
    processEnv[ENV_KEY] = "env_key";
    const fetchMock = vi.fn().mockResolvedValue(makeResponse(200, "{}"));
    const client = new Client({
      apiKey: "arg_key",
      fetch: fetchMock as unknown as typeof fetch,
    });
    await client.jobs.status("j1");
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(
      "Bearer arg_key",
    );
  });
});

describe("検出メソッド（Fake ApiClient）", () => {
  let fake: FakeApiClient;
  let client: Client;

  beforeEach(() => {
    fake = new FakeApiClient();
    fake.submitAnalysis.mockResolvedValue(JOB_CREATE);
    client = new Client({ apiClient: fake });
  });

  it("ship: scene_id パターンのボディを POST /analyze/ship 相当に送る", async () => {
    const res = await client.analyze.ship({ scene_id: "S1A_IW_GRDH_xxx" });
    expect(fake.submitAnalysis).toHaveBeenCalledWith("ship", {
      scene_id: "S1A_IW_GRDH_xxx",
      satellite_id: "sentinel-1",
    });
    expect(res).toEqual(JOB_CREATE);
  });

  it("ship: polygon + date パターンのボディを送る", async () => {
    await client.analyze.ship({
      polygon: "POLYGON((0 0,1 0,1 1,0 0))",
      date: "2026-01-10",
      date_direction: "nearest",
    });
    expect(fake.submitAnalysis).toHaveBeenCalledWith("ship", {
      polygon: "POLYGON((0 0,1 0,1 1,0 0))",
      date: "2026-01-10",
      date_direction: "nearest",
      satellite_id: "sentinel-1",
    });
  });

  it("oilslick: scene_id パターンで /analyze/oilslick に送る", async () => {
    await client.analyze.oilslick({ scene_id: "S1A_yyy" });
    expect(fake.submitAnalysis).toHaveBeenCalledWith("oilslick", {
      scene_id: "S1A_yyy",
      satellite_id: "sentinel-1",
    });
  });

  it("satellite_id を明示指定するとそれが尊重される", async () => {
    await client.analyze.ship({
      scene_id: "S1A_zzz",
      satellite_id: "sentinel-1",
    });
    expect(fake.submitAnalysis.mock.calls[0][1].satellite_id).toBe(
      "sentinel-1",
    );
  });

  it.each(["newbuilding", "disappearbuilding", "timeseries"] as const)(
    "%s: polygon + date_start + date_end のボディを送る",
    async (endpoint) => {
      await client.analyze[endpoint]({
        polygon: "POLYGON((0 0,1 0,1 1,0 0))",
        date_start: "2026-01-01",
        date_end: "2026-02-01",
      });
      expect(fake.submitAnalysis).toHaveBeenCalledWith(endpoint, {
        polygon: "POLYGON((0 0,1 0,1 1,0 0))",
        date_start: "2026-01-01",
        date_end: "2026-02-01",
        satellite_id: "sentinel-1",
      });
    },
  );

  it("lulc: polygon + month のボディに satellite_id=sentinel-2 を補完して送る", async () => {
    await client.analyze.lulc(LULC_PARAMS);
    expect(fake.submitAnalysis).toHaveBeenCalledWith("lulc", {
      ...LULC_PARAMS,
      satellite_id: "sentinel-2",
    });
  });

  it("embankment: polygon + 期間のボディに satellite_id=sentinel-2 を補完して送る", async () => {
    await client.analyze.embankment(EMBANKMENT_PARAMS);
    expect(fake.submitAnalysis).toHaveBeenCalledWith("embankment", {
      ...EMBANKMENT_PARAMS,
      satellite_id: "sentinel-2",
    });
  });

  it("embankment: satellite_id=sentinel-2 の明示指定はそのまま送る", async () => {
    await client.analyze.embankment({
      ...EMBANKMENT_PARAMS,
      satellite_id: "sentinel-2",
    });
    expect(fake.submitAnalysis).toHaveBeenCalledWith("embankment", {
      ...EMBANKMENT_PARAMS,
      satellite_id: "sentinel-2",
    });
  });

  it("レスポンスが JobCreateResponse として返る", async () => {
    const res = await client.analyze.ship({ scene_id: "S1A_xxx" });
    expect(res.job_id).toBe("j1");
    expect(res.status).toBe("pending");
  });
});

describe("プレビューメソッド（Fake ApiClient）", () => {
  let fake: FakeApiClient;
  let client: Client;

  beforeEach(() => {
    fake = new FakeApiClient();
    fake.previewAnalysis.mockResolvedValue(PREVIEW);
    client = new Client({ apiClient: fake });
  });

  it("preview.ship: scene_id パターンのボディを previewAnalysis に送る（ジョブは投入しない）", async () => {
    const res = await client.preview.ship({ scene_id: "S1A_IW_GRDH_xxx" });
    expect(fake.previewAnalysis).toHaveBeenCalledWith("ship", {
      scene_id: "S1A_IW_GRDH_xxx",
      satellite_id: "sentinel-1",
    });
    expect(fake.submitAnalysis).not.toHaveBeenCalled();
    expect(res).toEqual(PREVIEW);
  });

  it("preview.oilslick: polygon + date パターンのボディを送る", async () => {
    await client.preview.oilslick({
      polygon: "POLYGON((0 0,1 0,1 1,0 0))",
      date: "2026-01-10",
      date_direction: "nearest",
    });
    expect(fake.previewAnalysis).toHaveBeenCalledWith("oilslick", {
      polygon: "POLYGON((0 0,1 0,1 1,0 0))",
      date: "2026-01-10",
      date_direction: "nearest",
      satellite_id: "sentinel-1",
    });
  });

  it.each(["newbuilding", "disappearbuilding", "timeseries"] as const)(
    "preview.%s: polygon + date_start + date_end のボディを送る",
    async (endpoint) => {
      await client.preview[endpoint]({
        polygon: "POLYGON((0 0,1 0,1 1,0 0))",
        date_start: "2026-01-01",
        date_end: "2026-02-01",
      });
      expect(fake.previewAnalysis).toHaveBeenCalledWith(endpoint, {
        polygon: "POLYGON((0 0,1 0,1 1,0 0))",
        date_start: "2026-01-01",
        date_end: "2026-02-01",
        satellite_id: "sentinel-1",
      });
    },
  );

  it("preview.lulc: polygon + month のボディを送る（ジョブは投入しない）", async () => {
    await client.preview.lulc(LULC_PARAMS);
    expect(fake.previewAnalysis).toHaveBeenCalledWith("lulc", {
      ...LULC_PARAMS,
      satellite_id: "sentinel-2",
    });
    expect(fake.submitAnalysis).not.toHaveBeenCalled();
  });

  it("preview.embankment: polygon + 期間のボディを送る（ジョブは投入しない）", async () => {
    await client.preview.embankment(EMBANKMENT_PARAMS);
    expect(fake.previewAnalysis).toHaveBeenCalledWith("embankment", {
      ...EMBANKMENT_PARAMS,
      satellite_id: "sentinel-2",
    });
    expect(fake.submitAnalysis).not.toHaveBeenCalled();
  });

  it("previewAnalysis 未実装の ApiClient（旧 Fake 等）では SateaisError を投げる", () => {
    // previewAnalysis はオプショナルのため、旧実装は型エラーなく注入できる
    const legacy: ApiClient = {
      submitAnalysis: vi.fn<ApiClient["submitAnalysis"]>(),
      getJob: vi.fn<ApiClient["getJob"]>(),
      getJobResult: vi.fn<ApiClient["getJobResult"]>(),
    };
    const legacyClient = new Client({ apiClient: legacy });
    expect(() => legacyClient.preview.ship({ scene_id: "S1A_xxx" })).toThrow(
      SateaisError,
    );
    // ジョブ投入へのフォールバックはしない
    expect(legacy.submitAnalysis).not.toHaveBeenCalled();
  });
});

describe("JobsResource: status / result", () => {
  let fake: FakeApiClient;
  let client: Client;

  beforeEach(() => {
    fake = new FakeApiClient();
    client = new Client({ apiClient: fake });
  });

  it("status(id) が getJob を叩き JobStatusResponse を返す", async () => {
    fake.getJob.mockResolvedValue(jobStatus("processing"));
    const res = await client.jobs.status("j1");
    expect(fake.getJob).toHaveBeenCalledWith("j1");
    expect(res.status).toBe("processing");
  });

  it("result(id) が getJobResult を叩き GeoJSON を返す", async () => {
    fake.getJobResult.mockResolvedValue(GEOJSON);
    const res = await client.jobs.result("j1");
    expect(fake.getJobResult).toHaveBeenCalledWith("j1");
    expect(res).toEqual(GEOJSON);
  });

  it("resultArchive(id) が getJobResultArchive を叩き zip のバイト列を返す", async () => {
    fake.getJobResultArchive.mockResolvedValue(ZIP_BYTES);
    const res = await client.jobs.resultArchive("j1");
    expect(fake.getJobResultArchive).toHaveBeenCalledWith("j1");
    expect(res).toEqual(ZIP_BYTES);
  });

  it("getJobResultArchive 未実装の ApiClient では resultArchive が SateaisError を投げる", () => {
    const legacy: ApiClient = {
      submitAnalysis: vi.fn<ApiClient["submitAnalysis"]>(),
      getJob: vi.fn<ApiClient["getJob"]>(),
      getJobResult: vi.fn<ApiClient["getJobResult"]>(),
    };
    const legacyClient = new Client({ apiClient: legacy });
    expect(() => legacyClient.jobs.resultArchive("j1")).toThrow(SateaisError);
  });
});

describe("JobsResource.wait（fake timers）", () => {
  let fake: FakeApiClient;
  let client: Client;

  beforeEach(() => {
    vi.useFakeTimers();
    fake = new FakeApiClient();
    client = new Client({ apiClient: fake });
  });

  it("pending → processing → completed で結果を返し、onPoll が毎回呼ばれる", async () => {
    fake.getJob
      .mockResolvedValueOnce(jobStatus("pending"))
      .mockResolvedValueOnce(jobStatus("processing"))
      .mockResolvedValueOnce(jobStatus("completed"));
    fake.getJobResult.mockResolvedValue(GEOJSON);
    const onPoll = vi.fn();

    const promise = client.jobs.wait("j1", { intervalMs: 1_000, onPoll });
    await vi.runAllTimersAsync();
    const res = await promise;

    expect(res).toEqual(GEOJSON);
    expect(fake.getJob).toHaveBeenCalledTimes(3);
    expect(onPoll).toHaveBeenCalledTimes(3);
    expect(fake.getJobResult).toHaveBeenCalledWith("j1");
  });

  it("failed で error_code / error_message を載せて JobFailedError を投げる", async () => {
    fake.getJob.mockResolvedValue(
      jobStatus("failed", {
        error_code: "INFERENCE_FAILED",
        error_message: "model crashed",
        error: "INFERENCE_FAILED",
      }),
    );

    const promise = client.jobs
      .wait("j1", { intervalMs: 1_000 })
      .catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    const err = await promise;

    expect(err).toBeInstanceOf(JobFailedError);
    expect((err as JobFailedError).errorCode).toBe("INFERENCE_FAILED");
    expect((err as JobFailedError).errorMessage).toBe("model crashed");
    expect((err as JobFailedError).jobId).toBe("j1");
  });

  it("error_message 欠落時は errorMessage が null になる（#5）", async () => {
    fake.getJob.mockResolvedValue(
      jobStatus("failed", {
        error_code: "X",
        error_message: undefined,
        error: "X",
      }),
    );

    const promise = client.jobs
      .wait("j1", { intervalMs: 1_000 })
      .catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    const err = await promise;

    expect(err).toBeInstanceOf(JobFailedError);
    expect((err as JobFailedError).errorMessage).toBeNull();
  });

  it.each(["cancelled", "expired", "weird_unknown"])(
    "終端外/未知ステータス %s でポーリングを止め JobFailedError を投げる（#4）",
    async (status) => {
      // status は型上 JobStatus 4値だが、ランタイムは任意文字列が来うる
      fake.getJob.mockResolvedValue(
        jobStatus(status as JobStatus, { error_message: null }),
      );

      const promise = client.jobs
        .wait("j1", { intervalMs: 1_000 })
        .catch((e: unknown) => e);
      await vi.runAllTimersAsync();
      const err = await promise;

      expect(err).toBeInstanceOf(JobFailedError);
      expect((err as JobFailedError).errorCode).toBe(status);
      // 1 回ポーリングしただけで即終了（無限ループしない）
      expect(fake.getJob).toHaveBeenCalledTimes(1);
    },
  );

  it("timeoutMs == intervalMs の境界で完了するジョブを拾える（#6）", async () => {
    fake.getJob
      .mockResolvedValueOnce(jobStatus("pending"))
      .mockResolvedValueOnce(jobStatus("completed"));
    fake.getJobResult.mockResolvedValue(GEOJSON);

    const promise = client.jobs.wait("j1", {
      intervalMs: 1_000,
      timeoutMs: 1_000,
    });
    await vi.runAllTimersAsync();
    // 旧実装ではスリープ前判定で 1 回目のポーリング後に即タイムアウトしていた
    await expect(promise).resolves.toEqual(GEOJSON);
    expect(fake.getJob).toHaveBeenCalledTimes(2);
  });

  it("timeoutMs 超過で JobTimeoutError を投げる", async () => {
    fake.getJob.mockResolvedValue(jobStatus("pending"));

    const promise = client.jobs
      .wait("j1", { intervalMs: 1_000, timeoutMs: 2_000 })
      .catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    const err = await promise;

    expect(err).toBeInstanceOf(JobTimeoutError);
    expect((err as JobTimeoutError).jobId).toBe("j1");
  });

  it("各ポーリング間隔で getJob が呼ばれる（intervalMs を尊重）", async () => {
    fake.getJob
      .mockResolvedValueOnce(jobStatus("pending"))
      .mockResolvedValueOnce(jobStatus("completed"));
    fake.getJobResult.mockResolvedValue(GEOJSON);

    const promise = client.jobs.wait("j1", { intervalMs: 5_000 });
    // 1 回目のポーリングは即時
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.getJob).toHaveBeenCalledTimes(1);
    // interval 経過で 2 回目
    await vi.advanceTimersByTimeAsync(5_000);
    await promise;
    expect(fake.getJob).toHaveBeenCalledTimes(2);
  });

  it("既定のポーリング間隔は 30 秒", async () => {
    fake.getJob
      .mockResolvedValueOnce(jobStatus("pending"))
      .mockResolvedValueOnce(jobStatus("completed"));
    fake.getJobResult.mockResolvedValue(GEOJSON);

    const promise = client.jobs.wait("j1");
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fake.getJob).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(promise).resolves.toEqual(GEOJSON);
  });
});

describe("JobsResource: 結果形式の取り違え（fake timers）", () => {
  let fake: FakeApiClient;
  let client: Client;

  beforeEach(() => {
    vi.useFakeTimers();
    fake = new FakeApiClient();
    client = new Client({ apiClient: fake });
  });

  it("waitArchive: completed で zip のバイト列を返す", async () => {
    fake.getJob
      .mockResolvedValueOnce(jobStatus("processing"))
      .mockResolvedValueOnce(
        jobStatus("completed", { result_path: "/api/v1/jobs/j1/result.zip" }),
      );
    fake.getJobResultArchive.mockResolvedValue(ZIP_BYTES);

    const promise = client.jobs.waitArchive("j1", { intervalMs: 1_000 });
    await vi.runAllTimersAsync();

    await expect(promise).resolves.toEqual(ZIP_BYTES);
    expect(fake.getJob).toHaveBeenCalledTimes(2);
    expect(fake.getJobResult).not.toHaveBeenCalled();
  });

  it("waitArchive: failed で JobFailedError を投げる（wait と同じ扱い）", async () => {
    fake.getJob.mockResolvedValue(
      jobStatus("failed", { error_code: "INFERENCE_FAILED" }),
    );

    const promise = client.jobs
      .waitArchive("j1", { intervalMs: 1_000 })
      .catch((e: unknown) => e);
    await vi.runAllTimersAsync();

    expect(await promise).toBeInstanceOf(JobFailedError);
    expect(fake.getJobResultArchive).not.toHaveBeenCalled();
  });

  it("wait: 結果が zip のジョブでは GeoJSON を取りに行かず SateaisError を投げる", async () => {
    fake.getJob.mockResolvedValue(
      jobStatus("completed", { result_path: "/api/v1/jobs/j1/result.zip" }),
    );

    const promise = client.jobs.wait("j1").catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    const err = await promise;

    expect(err).toBeInstanceOf(SateaisError);
    expect((err as SateaisError).message).toContain("waitArchive");
    expect(fake.getJobResult).not.toHaveBeenCalled();
  });

  it("waitArchive: 結果が GeoJSON のジョブでは zip を取りに行かず SateaisError を投げる", async () => {
    fake.getJob.mockResolvedValue(
      jobStatus("completed", {
        result_path: "/api/v1/jobs/j1/result.geojson",
      }),
    );

    const promise = client.jobs.waitArchive("j1").catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    const err = await promise;

    expect(err).toBeInstanceOf(SateaisError);
    expect((err as SateaisError).message).toContain("client.jobs.wait");
    expect(fake.getJobResultArchive).not.toHaveBeenCalled();
  });

  it("result_path が無い completed ジョブは要求どおりの形式で取得する", async () => {
    fake.getJob.mockResolvedValue(jobStatus("completed"));
    fake.getJobResult.mockResolvedValue(GEOJSON);
    fake.getJobResultArchive.mockResolvedValue(ZIP_BYTES);

    const geojson = client.jobs.wait("j1");
    const zip = client.jobs.waitArchive("j1");
    await vi.runAllTimersAsync();

    await expect(geojson).resolves.toEqual(GEOJSON);
    await expect(zip).resolves.toEqual(ZIP_BYTES);
  });
});
