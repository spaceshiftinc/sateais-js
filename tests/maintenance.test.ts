/**
 * 計画停止の応答（503 `MAINTENANCE`）のテスト
 *
 * 応答の見分けと `Retry-After` の読み取り、`jobs.wait` が待ち続けること、投入を
 * 自動で送り直さないことを守る。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "../src/client";
import {
  JobTimeoutError,
  MaintenanceError,
  SateaisApiError,
} from "../src/errors";
import type { JobStatus, JobStatusResponse } from "../src/types";
import { FakeApiClient, makeResponse } from "./helpers";

const MAINTENANCE_BODY =
  '{"error":{"code":"MAINTENANCE","message":"Under maintenance."}}';

/** 固定の応答を返す fetch を結線した Client */
const clientReturning = (response: Response) => {
  const fetchMock = vi.fn().mockResolvedValue(response);
  const client = new Client({ apiKey: "k", fetch: fetchMock });
  return { client, fetchMock };
};

const maintenance = (retryAfter?: number) =>
  new MaintenanceError({
    code: "MAINTENANCE",
    message: "Under maintenance.",
    status: 503,
    retryAfter,
  });

const job = (status: JobStatus): JobStatusResponse => ({
  job_id: "j1",
  status,
  created_at: "2026-01-01T00:00:00Z",
  completed_at: null,
  result_path: null,
  error_code: null,
  error_message: null,
  error: null,
});

const GEOJSON = { type: "FeatureCollection" as const, features: [] };

afterEach(() => {
  vi.useRealTimers();
});

describe("503 MAINTENANCE の見分け", () => {
  it("MaintenanceError になり、これまでの SateaisApiError でも捕まる", async () => {
    const { client } = clientReturning(
      makeResponse(503, MAINTENANCE_BODY, "", { "Retry-After": "120" }),
    );
    const err = await client.jobs.status("j1").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(MaintenanceError);
    expect(err).toBeInstanceOf(SateaisApiError);
    expect(err).toMatchObject({
      name: "MaintenanceError",
      status: 503,
      code: "MAINTENANCE",
      message: "Under maintenance.",
      retryAfter: 120,
    });
  });

  it.each([
    [503, '{"error":{"code":"SERVICE_UNAVAILABLE","message":"x"}}'],
    [503, '{"message":"Service Unavailable"}'],
    [500, MAINTENANCE_BODY],
  ])("ほかの 5xx（%i %s）は SateaisApiError のまま", async (status, body) => {
    const { client } = clientReturning(
      makeResponse(status, body, "", { "Retry-After": "120" }),
    );
    const err = await client.jobs.status("j1").catch((e: unknown) => e);
    expect((err as Error).constructor).toBe(SateaisApiError);
  });

  it.each([
    [undefined, undefined],
    ["0", 0],
    ["", undefined],
    ["-5", undefined],
    ["1.5", undefined],
    ["soon", undefined],
    ["Wed, 99 Foo 2026 00:00:00 GMT", undefined],
    ["Wed, 21 Oct 2015 07:28:00 GMT", 0],
  ])("Retry-After %s は %s になる", async (header, expected) => {
    const { client } = clientReturning(
      makeResponse(
        503,
        MAINTENANCE_BODY,
        "",
        header === undefined ? {} : { "Retry-After": header },
      ),
    );
    const err = await client.jobs.status("j1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MaintenanceError);
    expect((err as MaintenanceError).retryAfter).toBe(expected);
  });

  it("数に収まらない桁の Retry-After は undefined になる", async () => {
    const { client } = clientReturning(
      makeResponse(503, MAINTENANCE_BODY, "", {
        "Retry-After": "9".repeat(400),
      }),
    );
    const err = await client.jobs.status("j1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MaintenanceError);
    expect((err as MaintenanceError).retryAfter).toBeUndefined();
  });

  it("HTTP の日付の Retry-After は残りの秒になる", async () => {
    vi.useFakeTimers({ now: new Date("2027-01-10T00:00:00Z") });
    const { client } = clientReturning(
      makeResponse(503, MAINTENANCE_BODY, "", {
        "Retry-After": "Sun, 10 Jan 2027 00:10:00 GMT",
      }),
    );
    const err = await client.jobs.status("j1").catch((e: unknown) => e);
    expect((err as MaintenanceError).retryAfter).toBe(600);
  });

  it("投入は自動で送り直さない（二重の投入を避ける）", async () => {
    const { client, fetchMock } = clientReturning(
      makeResponse(503, MAINTENANCE_BODY, "", { "Retry-After": "0" }),
    );
    await expect(client.analyze.ship({ scene_id: "S1A_x" })).rejects.toThrow(
      MaintenanceError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("jobs.wait: メンテナンス中は待ち続ける（fake timers）", () => {
  let fake: FakeApiClient;
  let client: Client;

  beforeEach(() => {
    vi.useFakeTimers();
    fake = new FakeApiClient();
    fake.getJobResult.mockResolvedValue(GEOJSON);
    client = new Client({ apiClient: fake });
  });

  it.each([
    [120, 120_000],
    [5, 30_000],
    [undefined, 30_000],
  ])(
    "Retry-After %s 秒なら、間隔 30 秒と比べて大きいほうの %i ms を待つ",
    async (retryAfter, expectedMs) => {
      fake.getJob
        .mockRejectedValueOnce(maintenance(retryAfter))
        .mockResolvedValueOnce(job("completed"));

      const promise = client.jobs.wait("j1", { intervalMs: 30_000 });
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(expectedMs - 1);
      expect(fake.getJob).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(promise).resolves.toEqual(GEOJSON);
    },
  );

  it("完了のあとの結果の取得で止まっていても待つ。完了の onPoll は 1 回だけ", async () => {
    fake.getJob.mockResolvedValue(job("completed"));
    fake.getJobResult.mockRejectedValueOnce(maintenance(60));
    const onPoll = vi.fn();

    const promise = client.jobs.wait("j1", { onPoll });
    promise.catch(() => {});
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toEqual(GEOJSON);
    expect(onPoll).toHaveBeenCalledTimes(1);
  });

  it("zip の結果でも、問い合わせと取得のどちらで止まっても待つ。既定の間隔も wait と同じ", async () => {
    const zip = new Uint8Array([0x50, 0x4b, 3, 4]);
    fake.getJob
      .mockResolvedValueOnce(job("processing"))
      .mockRejectedValueOnce(maintenance(60))
      .mockResolvedValue({
        ...job("completed"),
        result_path: "/api/v1/jobs/j1/result.zip",
      });
    fake.getJobResultArchive
      .mockRejectedValueOnce(maintenance(90))
      .mockResolvedValue(zip);
    const start = Date.now();
    const promise = client.jobs.waitArchive("j1");
    await vi.runAllTimersAsync();
    expect(await promise).toEqual(zip);
    expect(Date.now() - start).toBe((30 + 60 + 90) * 1_000);
    expect(fake.getJobResultArchive).toHaveBeenCalledTimes(2);
  });

  it("Retry-After が timeoutMs より長くても timeoutMs で抜ける", async () => {
    fake.getJob.mockRejectedValue(maintenance(3_600));
    const start = Date.now();

    const promise = client.jobs
      .wait("j1", { timeoutMs: 100_000 })
      .catch((e: unknown) => e);
    await vi.runAllTimersAsync();
    const error = (await promise) as JobTimeoutError;
    expect(error).toBeInstanceOf(JobTimeoutError);
    expect(error.message).toContain("API is under maintenance");
    expect(Date.now() - start).toBe(100_000);
  });

  it.each([undefined, 0])(
    "間隔 0 の指定でも、休まず打ち続けない（Retry-After %s）",
    async (retryAfter) => {
      fake.getJob
        .mockRejectedValueOnce(maintenance(retryAfter))
        .mockResolvedValue(job("completed"));
      const start = Date.now();

      const promise = client.jobs.wait("j1", { intervalMs: 0 });
      await vi.runAllTimersAsync();
      await promise;
      expect(Date.now() - start).toBe(1_000);
    },
  );

  it("setTimeout の上限を超える間隔でも、即時に回り続けない", async () => {
    fake.getJob
      .mockResolvedValueOnce(job("processing"))
      .mockRejectedValue(maintenance(60));

    client.jobs.wait("j1", { intervalMs: 3_000_000_000 }).catch(() => {});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fake.getJob).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_147_483_647);
    expect(fake.getJob).toHaveBeenCalledTimes(2);
  });

  it.each([3_601, 86_400, Number.MAX_SAFE_INTEGER])(
    "Retry-After %i 秒でも 1 時間で確かめ直す",
    async (retryAfter) => {
      fake.getJob
        .mockRejectedValueOnce(maintenance(retryAfter))
        .mockResolvedValueOnce(job("completed"));

      const promise = client.jobs.wait("j1");
      promise.catch(() => {});
      await vi.advanceTimersByTimeAsync(3_600_000 - 1);
      expect(fake.getJob).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(promise).resolves.toEqual(GEOJSON);
    },
  );

  it.each([500, 503])(
    "MAINTENANCE でない %i は今のまま送出する",
    async (status) => {
      const error = new SateaisApiError({
        code: "INTERNAL_ERROR",
        message: "boom",
        status,
      });
      fake.getJob.mockRejectedValue(error);
      await expect(client.jobs.wait("j1")).rejects.toBe(error);
      expect(fake.getJob).toHaveBeenCalledTimes(1);
    },
  );
});
