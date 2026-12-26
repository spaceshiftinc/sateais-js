/**
 * `@sateais/sdk` エントリポイント
 *
 * SateAIs REST API（Sentinel-1 SAR 検出・Sentinel-2 土地被覆分類 / 盛土検知）の TypeScript SDK。
 */

export {
  Client,
  AnalyzeResource,
  PreviewResource,
  JobsResource,
} from "./client";
export type { ClientOptions, WaitOptions } from "./client";

export { HttpApiClient, parseJsonSafe } from "./http";
export type { ApiClient, HttpApiClientConfig } from "./http";

export {
  SateaisError,
  SateaisApiError,
  AuthenticationError,
  ValidationError,
  InsufficientCreditsError,
  NotFoundError,
  RateLimitError,
  MaintenanceError,
  ResponseParseError,
  JobFailedError,
  JobTimeoutError,
} from "./errors";
export type { ApiErrorOptions } from "./errors";

export type {
  AnalysisEndpoint,
  SatelliteId,
  OrbitDirection,
  DateDirection,
  JobStatus,
  SceneIdInput,
  PolygonDateInput,
  SceneAnalyzeParams,
  PolygonPeriodParams,
  LulcParams,
  EmbankmentParams,
  JobCreateResponse,
  JobStatusResponse,
  CoverageMethod,
  Coverage,
  SceneWarning,
  PreviewCredits,
  PreviewResponse,
  GeoJSONGeometry,
  GeoJSONFeature,
  GeoJSONResponse,
  ApiErrorEnvelope,
} from "./types";
