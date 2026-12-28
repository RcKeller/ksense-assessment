import type { AlertLists, RawPatient, SubmissionResponse } from "./types.js";

const DEFAULT_BASE_URL = "https://assessment.ksensetech.com/api";
const DEFAULT_PAGE_LIMIT = 20;
const MAX_PAGE_LIMIT = 20;
const DEFAULT_MAX_RETRIES = 6;
const DEFAULT_BASE_DELAY_MS = 500;
const DEFAULT_REQUEST_DELAY_MS = 350;
const MAX_BACKOFF_MS = 30_000;
const MAX_PAGES_GUARD = 100;

export interface DemoMedClientOptions {
  apiKey: string;
  baseUrl?: string;
  pageLimit?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  requestDelayMs?: number;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
}

interface NormalizedPage {
  patients: RawPatient[];
  hasNext: boolean;
}

class RetryableRequestError extends Error {
  constructor(
    message: string,
    readonly retryDelayMs?: number,
  ) {
    super(message);
    this.name = "RetryableRequestError";
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRetryDelayMs(response: Response, bodyText: string): number | undefined {
  // The API reports 429 cooldowns via JSON `retry_after` (seconds); also honor the HTTP header.
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (isRecord(parsed) && typeof parsed.retry_after === "number" && parsed.retry_after > 0) {
      return Math.ceil(parsed.retry_after * 1000) + 200;
    }
  } catch {
    // Non-JSON error body; fall through to header check.
  }

  const header = response.headers.get("retry-after");
  if (!header) {
    return undefined;
  }

  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.ceil(seconds * 1000) + 200;
  }

  const retryDate = Date.parse(header);
  if (!Number.isNaN(retryDate)) {
    const delta = retryDate - Date.now();
    if (delta > 0) {
      return delta + 200;
    }
  }

  return undefined;
}

export function normalizePatientsPage(
  payload: unknown,
  requestedPage: number,
  requestedLimit: number,
): NormalizedPage {
  if (Array.isArray(payload)) {
    const patients = payload.filter(isRecord) as RawPatient[];
    return { patients, hasNext: patients.length >= requestedLimit };
  }

  if (!isRecord(payload)) {
    throw new RetryableRequestError("Unexpected non-object response from /patients");
  }

  const rawItems = Array.isArray(payload.data)
    ? payload.data
    : Array.isArray(payload.patients)
      ? payload.patients
      : null;

  if (!rawItems) {
    throw new RetryableRequestError("Response missing patient array (`data` or `patients`)");
  }

  const patients = rawItems.filter(isRecord) as RawPatient[];

  if (patients.length === 0) {
    return { patients, hasNext: false };
  }

  // Standard envelope: { data, pagination: { page, limit, total, totalPages, hasNext } }
  if (isRecord(payload.pagination)) {
    const { hasNext, totalPages, page } = payload.pagination;
    if (typeof hasNext === "boolean") {
      return { patients, hasNext };
    }
    if (typeof totalPages === "number") {
      const current = typeof page === "number" ? page : requestedPage;
      return { patients, hasNext: current < totalPages };
    }
  }

  // Alternate envelope observed from API: { patients, count, total_records, current_page, per_page }
  if (typeof payload.total_records === "number") {
    const perPage =
      typeof payload.per_page === "number" && payload.per_page > 0
        ? payload.per_page
        : requestedLimit;
    const currentPage =
      typeof payload.current_page === "number" ? payload.current_page : requestedPage;
    const totalPages = Math.ceil(payload.total_records / perPage);
    return { patients, hasNext: currentPage < totalPages };
  }

  // Fallback when pagination metadata is missing altogether.
  return { patients, hasNext: patients.length > 0 };
}

export class DemoMedClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly pageLimit: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly requestDelayMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;

  constructor(options: DemoMedClientOptions) {
    if (!options.apiKey.trim()) {
      throw new Error("API key is required");
    }

    this.apiKey = options.apiKey.trim();
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.pageLimit = Math.min(
      Math.max(1, options.pageLimit ?? DEFAULT_PAGE_LIMIT),
      MAX_PAGE_LIMIT,
    );
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
    this.requestDelayMs = options.requestDelayMs ?? DEFAULT_REQUEST_DELAY_MS;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.sleepFn = options.sleepFn ?? defaultSleep;
  }

  private isRetryableStatus(status: number): boolean {
    return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
  }

  private backoffDelayMs(attempt: number): number {
    return Math.min(this.baseDelayMs * 2 ** attempt, MAX_BACKOFF_MS);
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit = {},
    parseResponse?: (payload: unknown) => T,
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      "x-api-key": this.apiKey,
      ...(init.headers as Record<string, string> | undefined),
    };

    let lastError: unknown;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const response = await this.fetchFn(url, { ...init, headers });
        const bodyText = await response.text();

        if (this.isRetryableStatus(response.status)) {
          const retryDelayMs =
            response.status === 429 ? parseRetryDelayMs(response, bodyText) : undefined;
          throw new RetryableRequestError(
            `HTTP ${response.status} from ${path}`,
            retryDelayMs,
          );
        }

        if (!response.ok) {
          throw new ApiError(
            `HTTP ${response.status} from ${path}: ${bodyText.slice(0, 200)}`,
            response.status,
          );
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(bodyText);
        } catch {
          throw new RetryableRequestError(`Malformed JSON response from ${path}`);
        }

        return parseResponse ? parseResponse(parsed) : (parsed as T);
      } catch (error) {
        if (error instanceof ApiError) {
          throw error;
        }

        lastError = error;

        if (attempt === this.maxRetries) {
          break;
        }

        const delayMs =
          error instanceof RetryableRequestError && error.retryDelayMs !== undefined
            ? error.retryDelayMs
            : this.backoffDelayMs(attempt);

        await this.sleepFn(delayMs);
      }
    }

    throw new Error(
      `Request to ${path} failed after ${this.maxRetries + 1} attempts: ${
        lastError instanceof Error ? lastError.message : String(lastError)
      }`,
    );
  }

  async fetchAllPatients(): Promise<RawPatient[]> {
    const patients: RawPatient[] = [];
    const seenIds = new Set<string>();

    for (let page = 1; page <= MAX_PAGES_GUARD; page++) {
      if (page > 1 && this.requestDelayMs > 0) {
        await this.sleepFn(this.requestDelayMs);
      }

      const path = `/patients?page=${page}&limit=${this.pageLimit}`;
      const normalized = await this.requestJson(path, { method: "GET" }, (payload) =>
        normalizePatientsPage(payload, page, this.pageLimit),
      );

      for (const patient of normalized.patients) {
        const id =
          typeof patient.patient_id === "string" ? patient.patient_id.trim() : undefined;
        if (id) {
          if (seenIds.has(id)) {
            continue;
          }
          seenIds.add(id);
        }
        patients.push(patient);
      }

      if (!normalized.hasNext || normalized.patients.length === 0) {
        break;
      }
    }

    return patients;
  }

  async submitAssessment(alerts: AlertLists): Promise<SubmissionResponse> {
    return this.requestJson<SubmissionResponse>("/submit-assessment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(alerts),
    });
  }
}
