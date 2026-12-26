# @sateais/sdk

[日本語](https://github.com/spaceshiftinc/sateais-js/blob/v0.2.0/README.md) | **English**

The official JavaScript / TypeScript SDK for SateAIs. It provides async/await
programmatic access to the SAR satellite image analysis APIs (ship detection,
oil slick detection, new / disappeared building detection, and time-series change
detection). The currently supported satellite is Sentinel-1, with additional
satellites planned in future releases.

```bash
npm install @sateais/sdk
```

Zero dependencies (uses the standard `fetch`), dual ESM / CommonJS output, and
bundled type definitions (`.d.ts`). Runs on Node.js 18+ and modern browsers.

## Quickstart

```ts
import { Client } from "@sateais/sdk";

const client = new Client({ apiKey: process.env.SATEAIS_API_KEY });
const job = await client.analyze.ship({ scene_id: "S1A_IW_GRDH_..." });
const result = await client.jobs.wait(job.job_id); // poll until completion
console.log(result.features.length, "ships found");
```

## Authentication

API keys can be issued from the [SateAIs Console](https://console.spcsft.com).

Resolution order: `apiKey` argument > `SATEAIS_API_KEY` environment variable

```ts
// 1) Explicit
const client = new Client({ apiKey: "sk_live_xxxxx" });

// 2) Resolved automatically from the SATEAIS_API_KEY environment variable
const client = new Client();
```

```bash
export SATEAIS_API_KEY=sk_live_xxxxx
```

If the API key cannot be resolved, an `AuthenticationError` is thrown.

## Client options

Main options accepted by `new Client(options)`:

| Option | Default | Description |
| --- | --- | --- |
| `apiKey` | `SATEAIS_API_KEY` env var | API key |
| `baseUrl` | `https://api.spcsft.com/api/v1` | API base URL (trailing slashes are stripped) |
| `timeoutMs` | `30_000` | Timeout **per request** (ms). `0` / negative disables it |
| `fetch` | global `fetch` | Replaceable fetch implementation |

> `Client`'s `timeoutMs` is a per-request timeout. It is distinct from `jobs.wait`'s
> `timeoutMs` (the overall wait until completion), so do not confuse the two.
> Passing `0` or a negative value disables the timeout (it does not abort immediately).

## SDK

### Analysis methods

| Method | Input pattern |
| --- | --- |
| `client.analyze.ship(...)` | `scene_id`, or `polygon`+`date` |
| `client.analyze.oilslick(...)` | Same as above |
| `client.analyze.newbuilding(...)` | `polygon`+`date_start`+`date_end` |
| `client.analyze.disappearbuilding(...)` | Same as above |
| `client.analyze.timeseries(...)` | Same as above |

There are two input patterns:

```ts
// scene_id family (ship / oilslick): scene ID, or polygon + a single date
await client.analyze.ship({ satellite_id: "sentinel-1", scene_id: "S1A_IW_GRDH_..." });
await client.analyze.oilslick({
  satellite_id: "sentinel-1",
  polygon: "POLYGON((...))",          // WKT
  date: "2026-05-01",
  date_direction: "before",           // optional
  orbit_direction: "ascending",       // optional
});

// polygon + date range family (newbuilding / disappearbuilding / timeseries)
await client.analyze.timeseries({
  satellite_id: "sentinel-1",
  polygon: "POLYGON((...))",          // WKT
  date_start: "2026-01-01",
  date_end: "2026-05-01",
  orbit_direction: "ascending",       // optional
});
```

The currently supported `satellite_id` value is `"sentinel-1"`. The return value
is a `JobCreateResponse` (`job_id` / `status` / `created_at`, etc.). See the
[API reference](https://docs.spcsft.com/) for detailed parameters.

#### Input limits

The `polygon` area and the date range have server-side limits (jobs exceeding them are rejected with `ValidationError`).

| Method | Max area | Max range |
| --- | --- | --- |
| `newbuilding` / `disappearbuilding` | 30000 km² | — |
| `timeseries` | 50 km² | `date_start`–`date_end` within 3 years |

> `ship` / `oilslick` process a single scene, so they have no area limit. With `polygon`+`date`,
> the nearest scene within ±14 days of `date` is selected automatically.

### Pre-submission preview

`client.preview.<name>()` — same method names and parameters as the analysis
methods — returns the estimated credit consumption, your current balance, and the
AOI coverage without submitting a job. Previews consume no credits.

```ts
const preview = await client.preview.newbuilding({
  polygon: "POLYGON((...))",
  date_start: "2026-01-01",
  date_end: "2026-05-01",
});

console.log(preview.credits.estimated);  // estimated credit consumption (upper bound)
console.log(preview.credits.balance);    // current balance
console.log(preview.credits.sufficient); // whether the balance covers the estimate
console.log(preview.coverage?.ratio);    // scene coverage of the AOI (0.0–1.0)
console.log(preview.warnings);           // warnings such as LOW_AOI_COVERAGE
```

> - An insufficient balance is not an error (it is returned as
>   `credits.sufficient: false`). Actually submitting the job would fail with 402
>   (`InsufficientCreditsError`).
> - For inputs whose area is not determined (e.g. `scene_id`), credits cannot be
>   estimated: `credits.estimated` is `null` (with `CREDITS_NOT_ESTIMABLE` in `warnings`).
> - Actual consumption never exceeds the estimate (the estimate is an upper bound).
> - If the scene search fails or finds nothing, `coverage` is `null`.
> - A successful preview does not guarantee submission will succeed (e.g. the
>   concurrency limit may return 429).

### Job management

```ts
const job = await client.jobs.status(jobId);     // fetch the current state once
const geojson = await client.jobs.result(jobId); // result of a completed job (GeoJSON)

const geojson = await client.jobs.wait(jobId, {
  intervalMs: 30_000,                            // poll interval (default 30s)
  timeoutMs: 3_600_000,                          // timeout, unlimited if omitted
  onPoll: (job) => console.log(job.status),      // callback on each poll
});
```

> Analysis can take 30–60 minutes. The default poll interval of `jobs.wait` is
> 30 seconds.
>
> `jobs.wait` returns the result on `completed`, and throws `JobFailedError` to stop
> polling on `failed` and other terminal statuses such as `cancelled` / `expired`
> (including unknown statuses). `timeoutMs` is unlimited when omitted.
>
> During planned maintenance `jobs.wait` does not throw: it keeps waiting, sleeping for
> the larger of `Retry-After` (capped at one hour) and `intervalMs` (this time counts toward `timeoutMs`).

### Exceptions

All exceptions inherit from the base class `SateaisError`.

| Exception | Condition |
| --- | --- |
| `AuthenticationError` | 401 / 403, or unresolved API key |
| `ValidationError` | 400 (e.g. invalid required parameters) |
| `InsufficientCreditsError` | 402 (insufficient credits) |
| `NotFoundError` | 404 / 410 (including expired result retention) |
| `RateLimitError` | 429 (rate limited) |
| `MaintenanceError` | 503 `MAINTENANCE` (planned maintenance). `retryAfter` holds the seconds until the expected resumption (`undefined` if unavailable) |
| `SateaisApiError` | Other HTTP errors (holds `status` / `code` / `message`) |
| `ResponseParseError` | A 2xx response body is not JSON (holds `status`; transport / parse layer issue) |
| `JobFailedError` | Job failed / non-progress terminal status during `wait()` (holds `errorCode` / `errorMessage`) |
| `JobTimeoutError` | `wait()` timed out |

```ts
import { Client, JobFailedError, RateLimitError } from "@sateais/sdk";

try {
  const result = await client.jobs.wait(job.job_id);
} catch (err) {
  if (err instanceof JobFailedError) {
    console.error("analysis failed:", err.errorCode, err.errorMessage);
  } else if (err instanceof RateLimitError) {
    console.error("rate limit reached");
  } else {
    throw err;
  }
}
```

`MaintenanceError` is a subclass of `SateaisApiError`. The SDK never resends a submission
(`client.analyze.*`) automatically, to avoid duplicate jobs. Wait about `retryAfter`
seconds and submit again. In browsers, `retryAfter` is `undefined` unless the API exposes
`Retry-After` via CORS.

## Client identification (`X-SateAIs-Client`)

The SDK sends `X-SateAIs-Client: sateais-js/<version>` so the API can tell which SDK is
calling. By default it is sent only in Node.js-compatible runtimes. It is not sent in
browsers, because the current API's CORS policy does not allow this header. Pass
`new Client({ sendClientHeader: true })` to send it, or `false` to turn it off.

## ESM / CJS / TypeScript

- **ESM**: `import { Client } from "@sateais/sdk";`
- **CommonJS**: `const { Client } = require("@sateais/sdk");`
- **Bundled types**: `.d.ts` files ship with the package, so type completion works
  without any extra `@types/*`.

## Support

For technical inquiries, please contact [console-support@spcsft.com](mailto:console-support@spcsft.com).

## Related documents

- [docs/ARCHITECTURE.md](https://github.com/spaceshiftinc/sateais-js/blob/v0.2.0/docs/ARCHITECTURE.md) — internal structure and design principles
- [docs/CONTRIBUTING.md](https://github.com/spaceshiftinc/sateais-js/blob/v0.2.0/docs/CONTRIBUTING.md) — contributor guide
- [CHANGELOG.md](https://github.com/spaceshiftinc/sateais-js/blob/v0.2.0/CHANGELOG.md) — change history

## License

MIT — see [LICENSE](https://github.com/spaceshiftinc/sateais-js/blob/v0.2.0/LICENSE).
