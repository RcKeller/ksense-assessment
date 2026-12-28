import { describe, expect, it, vi } from "vitest";
import { ApiError, DemoMedClient, normalizePatientsPage } from "../src/client.js";

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("normalizePatientsPage", () => {
  it("normalizes both standard `data` and alternate `patients` envelopes", () => {
    const standard = normalizePatientsPage(
      {
        data: [{ patient_id: "DEMO001" }],
        pagination: { page: 1, limit: 20, total: 47, totalPages: 3, hasNext: true },
      },
      1,
      20,
    );
    expect(standard).toEqual({
      patients: [{ patient_id: "DEMO001" }],
      hasNext: true,
    });

    const alternate = normalizePatientsPage(
      {
        patients: [{ patient_id: "DEMO042" }],
        count: 1,
        total_records: 47,
        current_page: 3,
        per_page: 20,
      },
      3,
      20,
    );
    expect(alternate).toEqual({
      patients: [{ patient_id: "DEMO042" }],
      hasNext: false,
    });
  });
});

describe("DemoMedClient", () => {
  it("fetches all pages across inconsistent response shapes and deduplicates records", async () => {
    const responses = [
      jsonResponse({
        data: [{ patient_id: "DEMO001" }, { patient_id: "DEMO002" }],
        pagination: { page: 1, limit: 2, total: 3, totalPages: 2, hasNext: true },
      }),
      jsonResponse({
        patients: [{ patient_id: "DEMO002" }, { patient_id: "DEMO003" }],
        count: 2,
        total_records: 3,
        current_page: 2,
        per_page: 2,
      }),
    ];

    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => {
      const next = responses.shift();
      if (!next) {
        throw new Error("Unexpected extra fetch call");
      }
      return next;
    });
    const sleepFn = vi.fn(async () => {});

    const client = new DemoMedClient({
      apiKey: "test-key",
      pageLimit: 2,
      requestDelayMs: 0,
      fetchFn,
      sleepFn,
    });

    const patients = await client.fetchAllPatients();

    expect(patients.map((p) => p.patient_id)).toEqual(["DEMO001", "DEMO002", "DEMO003"]);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn).toHaveBeenNthCalledWith(
      1,
      "https://assessment.ksensetech.com/api/patients?page=1&limit=2",
      expect.objectContaining({
        headers: expect.objectContaining({ "x-api-key": "test-key" }),
      }),
    );
  });

  it("retries on 429 rate limits using JSON retry_after or Retry-After header", async () => {
    const responses = [
      jsonResponse({ error: "Rate limit exceeded", retry_after: 4 }, 429),
      jsonResponse({ error: "Rate limit exceeded" }, 429, { "Retry-After": "2" }),
      jsonResponse({
        data: [{ patient_id: "DEMO001" }],
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false },
      }),
    ];

    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => responses.shift()!);
    const sleepFn = vi.fn(async () => {});

    const client = new DemoMedClient({
      apiKey: "test-key",
      requestDelayMs: 0,
      fetchFn,
      sleepFn,
    });

    const patients = await client.fetchAllPatients();

    expect(patients).toHaveLength(1);
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(sleepFn).toHaveBeenNthCalledWith(1, 4200);
    expect(sleepFn).toHaveBeenNthCalledWith(2, 2200);
  });

  it("retries transient 500/503 errors with exponential backoff", async () => {
    const responses = [
      new Response("Internal Server Error", { status: 500 }),
      new Response("Service Unavailable", { status: 503 }),
      jsonResponse({
        data: [{ patient_id: "DEMO001" }],
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1, hasNext: false },
      }),
    ];

    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => responses.shift()!);
    const sleepFn = vi.fn(async () => {});

    const client = new DemoMedClient({
      apiKey: "test-key",
      baseDelayMs: 100,
      requestDelayMs: 0,
      fetchFn,
      sleepFn,
    });

    const patients = await client.fetchAllPatients();

    expect(patients).toHaveLength(1);
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(sleepFn).toHaveBeenNthCalledWith(1, 100);
    expect(sleepFn).toHaveBeenNthCalledWith(2, 200);
  });

  it("fails immediately on non-retryable 401 errors", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ error: "Unauthorized" }, 401));
    const sleepFn = vi.fn(async () => {});

    const client = new DemoMedClient({
      apiKey: "bad-key",
      requestDelayMs: 0,
      fetchFn,
      sleepFn,
    });

    await expect(client.fetchAllPatients()).rejects.toBeInstanceOf(ApiError);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(sleepFn).not.toHaveBeenCalled();
  });

  it("throws after exhausting maxRetries on persistent server failures", async () => {
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => new Response("Error", { status: 503 }));
    const sleepFn = vi.fn(async () => {});

    const client = new DemoMedClient({
      apiKey: "test-key",
      maxRetries: 2,
      baseDelayMs: 50,
      requestDelayMs: 0,
      fetchFn,
      sleepFn,
    });

    await expect(client.fetchAllPatients()).rejects.toThrow("failed after 3 attempts");
    expect(fetchFn).toHaveBeenCalledTimes(3);
    expect(sleepFn).toHaveBeenCalledTimes(2);
  });

  it("submits alert lists via POST and retries transient failures", async () => {
    const responses = [
      new Response("Temporarily Unavailable", { status: 503 }),
      jsonResponse({
        success: true,
        message: "Assessment submitted successfully",
        results: { score: 100, percentage: 100, status: "PASS" },
      }),
    ];

    const fetchFn = vi.fn<typeof fetch>().mockImplementation(async () => responses.shift()!);
    const sleepFn = vi.fn(async () => {});

    const client = new DemoMedClient({
      apiKey: "test-key",
      baseDelayMs: 50,
      fetchFn,
      sleepFn,
    });

    const payload = {
      high_risk_patients: ["DEMO002"],
      fever_patients: ["DEMO005"],
      data_quality_issues: ["DEMO004"],
    };

    const result = await client.submitAssessment(payload);

    expect(result.success).toBe(true);
    expect(result.results?.percentage).toBe(100);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn).toHaveBeenLastCalledWith(
      "https://assessment.ksensetech.com/api/submit-assessment",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "x-api-key": "test-key",
          "Content-Type": "application/json",
        }),
        body: JSON.stringify(payload),
      }),
    );
  });
});
