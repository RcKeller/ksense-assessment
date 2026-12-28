# DemoMed Healthcare API Assessment

TypeScript client and risk scoring CLI for the DemoMed Healthcare API (`/api/patients` and `/api/submit-assessment`).

## Requirements & Setup

- Node.js 20+ (uses native `fetch`; no external HTTP client dependencies)

```bash
npm install
cp .env.example .env
```

Set `KSENSE_API_KEY` in `.env` (`.env` and `node_modules/` are git-ignored).

## Commands

```bash
npm test            # Run Vitest unit suite (18 tests)
npm run typecheck   # Strict TypeScript check (tsc --noEmit)
npm run build       # Compile to dist/
npm start           # Dry run against live API (prints counts and payload, does not submit)
npm run submit      # Fetch live data and POST results to /api/submit-assessment
```

`npm start` defaults to a dry run so alert lists can be inspected before spending one of the 3 submission attempts.

## Architecture Notes

- `src/types.ts` types raw API fields as `unknown` so malformed values are narrowed explicitly in parsers rather than assumed valid at runtime.
- `src/scoring.ts` keeps parsing, scoring, and alert classification pure and decoupled from HTTP I/O. Blood pressure scoring evaluates from Stage 2 down to Normal so mismatched systolic/diastolic readings take the higher risk stage.
- `src/client.ts` requests `limit=20` (the documented maximum) with a 350ms inter-page delay to avoid unnecessary rate-limit pressure, deduplicates records by `patient_id`, retries `429`/`5xx`/malformed-JSON failures, and fails fast on non-retryable `4xx` responses (`400`/`401`/`403`). `fetchFn` and `sleepFn` are injectable so client tests stay deterministic and fast without extra mocking dependencies.
- `src/index.ts` loads `.env` via `dotenv`, executes the pipeline, and gates submission behind `--submit`.

## How I verified this

1. Inspected raw `/api/patients` traffic before finalizing the client. Live responses surfaced two behaviors not shown in the example payload:
   - Page 3 returned `{ patients, count, total_records, current_page, per_page }` instead of `{ data, pagination, metadata }`.
   - `429` responses reported the cooldown in the JSON body (`{"retry_after": 5}`, up to 25 seconds under burst) without a `Retry-After` HTTP header.
2. Audited boundary and multi-category cases by hand across all 47 live records (`DEMO001`–`DEMO048`, with `DEMO011` absent from the dataset):
   - `DEMO001` (`120/80`, age `45`, temp `98.6`): systolic `120` is Elevated (1), diastolic `80` is Stage 1 (2), so BP scores `2` and age scores `1` for a total of `3` (excluded from `high_risk_patients`).
   - `DEMO007` (`150/95`, age `41`, temp `"TEMP_ERROR"`): invalid temperature scores `0` and flags data quality, while BP (3) + age (1) reaches `4`, placing it in both `high_risk_patients` and `data_quality_issues`.
   - `DEMO023` (`150/`, age `54`, temp `99.7`): partial BP scores `0` and flags data quality, while `99.7` still qualifies for `fever_patients`.
   - `DEMO035` (`age: null`), `DEMO036` (missing `blood_pressure` key), and `DEMO043` (`age: "fifty-three"`): each scores `0` on the missing/malformed field and appears in `data_quality_issues`.
   - `DEMO037` (age `39`, `120/78`, temp `104.1`) and `DEMO038` (age `57`, `88/55`, temp `102.8`): both total `3` (just below the high-risk cutoff) and appear only in `fever_patients`.
3. Ran `npm test` (18 unit tests across `tests/scoring.test.ts` and `tests/client.test.ts`) and `npm run typecheck`, confirmed live dry-run output (`47` patients: `20` high-risk, `9` fever, `8` data quality), then submitted with `npm run submit`. Attempt 1 scored `100/100` (`PASS`, `20/20` high-risk, `9/9` fever, `8/8` data quality).

### What I would test next with more time

- Per-request timeouts via `AbortSignal.timeout` and retry behavior on hung/aborted sockets rather than only HTTP status failures.
- Backoff jitter and cap behavior under sustained `429`/`503` failure sequences.
- Additional malformed payload variants not seen in this 47-record dataset, such as temperatures with units (`"99.6°F"`), whitespace inside BP strings (`"120 / 80"`), or a `200` response where `data` is `null` or non-array.
- A CLI integration test spawning `src/index.ts` against a local `http.createServer` mock to verify exit codes, missing `KSENSE_API_KEY` handling, and `--submit` gating.

## AI usage

I used **Google Antigravity** to scaffold the TypeScript/Vitest setup, draft initial boundary test cases in `tests/scoring.test.ts`, and generate the first pass of the retry/pagination loop in `src/client.ts`.

Testing that first pass against the live `/api/patients` endpoint exposed two broken assumptions that I had to fix:

First, the initial retry handler only checked the HTTP `Retry-After` header on `429` responses. When running against the live endpoint with `limit=5`, `429` responses returned `{"retry_after": 25}` in the JSON body with no `Retry-After` header, which caused the client to keep retrying inside the cooldown window. I updated `parseRetryDelayMs` in `src/client.ts` to read JSON `retry_after` first, fall back to the `Retry-After` header (numeric seconds or HTTP-date), and default to exponential backoff, and bumped the default page size to `limit=20` with a 350ms delay between pages.

Second, the initial pagination code assumed every page used `{ data, pagination }`. Inspecting live responses caught page 3 returning `{ patients, count, total_records, current_page, per_page }`, which would have dropped the last 7 records. I extracted `normalizePatientsPage` in `src/client.ts` to handle both envelopes and added mocked tests in `tests/client.test.ts` verifying both page shapes and both `429` cooldown mechanisms.
