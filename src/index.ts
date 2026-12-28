import "dotenv/config";
import { DemoMedClient } from "./client.js";
import { buildAlertLists } from "./scoring.js";

async function main(): Promise<void> {
  const apiKey = process.env.KSENSE_API_KEY;
  if (!apiKey) {
    console.error("Missing KSENSE_API_KEY. Copy .env.example to .env and set your API key.");
    process.exit(1);
  }

  const baseUrl = process.env.KSENSE_API_BASE_URL;
  const shouldSubmit = process.argv.includes("--submit");

  const client = new DemoMedClient({ apiKey, baseUrl });

  console.log("Fetching patient records...");
  const patients = await client.fetchAllPatients();
  const alerts = buildAlertLists(patients);

  console.log(`Processed ${patients.length} patients.`);
  console.log(
    JSON.stringify(
      {
        counts: {
          total_patients: patients.length,
          high_risk_patients: alerts.high_risk_patients.length,
          fever_patients: alerts.fever_patients.length,
          data_quality_issues: alerts.data_quality_issues.length,
        },
        payload: alerts,
      },
      null,
      2,
    ),
  );

  if (!shouldSubmit) {
    console.log("\nDry run complete. Re-run with --submit (or `npm run submit`) to submit.");
    return;
  }

  console.log("\nSubmitting assessment...");
  const response = await client.submitAssessment(alerts);
  console.log(JSON.stringify(response, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
