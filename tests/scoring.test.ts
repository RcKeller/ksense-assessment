import { describe, expect, it } from "vitest";
import {
  assessPatient,
  buildAlertLists,
  scoreAge,
  scoreBloodPressure,
  scoreTemperature,
} from "../src/scoring.js";
import type { RawPatient } from "../src/types.js";

describe("scoreBloodPressure", () => {
  it("scores boundary values for each blood pressure stage", () => {
    expect(scoreBloodPressure("119/79")).toEqual({ score: 0, valid: true });
    expect(scoreBloodPressure("88/55")).toEqual({ score: 0, valid: true });

    expect(scoreBloodPressure("120/79")).toEqual({ score: 1, valid: true });
    expect(scoreBloodPressure("129/79")).toEqual({ score: 1, valid: true });

    expect(scoreBloodPressure("130/79")).toEqual({ score: 2, valid: true });
    expect(scoreBloodPressure("139/79")).toEqual({ score: 2, valid: true });
    expect(scoreBloodPressure("119/80")).toEqual({ score: 2, valid: true });
    expect(scoreBloodPressure("119/89")).toEqual({ score: 2, valid: true });

    expect(scoreBloodPressure("140/79")).toEqual({ score: 3, valid: true });
    expect(scoreBloodPressure("119/90")).toEqual({ score: 3, valid: true });
    expect(scoreBloodPressure("140/90")).toEqual({ score: 3, valid: true });
    expect(scoreBloodPressure("190/120")).toEqual({ score: 3, valid: true });
  });

  it("uses the higher risk stage when systolic and diastolic differ", () => {
    // Systolic 120 (Elevated) vs Diastolic 80 (Stage 1) -> Stage 1
    expect(scoreBloodPressure("120/80")).toEqual({ score: 2, valid: true });
    // Systolic 125 (Elevated) vs Diastolic 82 (Stage 1) -> Stage 1
    expect(scoreBloodPressure("125/82")).toEqual({ score: 2, valid: true });
    // Systolic 115 (Normal) vs Diastolic 92 (Stage 2) -> Stage 2
    expect(scoreBloodPressure("115/92")).toEqual({ score: 3, valid: true });
    // Systolic 145 (Stage 2) vs Diastolic 72 (Normal) -> Stage 2
    expect(scoreBloodPressure("145/72")).toEqual({ score: 3, valid: true });
    // Systolic 135 (Stage 1) vs Diastolic 75 (Normal) -> Stage 1
    expect(scoreBloodPressure("135/75")).toEqual({ score: 2, valid: true });
  });

  it("scores 0 and marks invalid for malformed or missing blood pressure values", () => {
    const invalidInputs: unknown[] = [
      "150/",
      "/90",
      "INVALID",
      "INVALID_BP_FORMAT",
      "N/A",
      "",
      "   ",
      null,
      undefined,
      120,
      "120/80/90",
      "0/80",
      "-120/80",
    ];

    for (const input of invalidInputs) {
      expect(scoreBloodPressure(input), `input=${String(input)}`).toEqual({
        score: 0,
        valid: false,
      });
    }
  });
});

describe("scoreTemperature", () => {
  it("scores boundary values across temperature bands", () => {
    expect(scoreTemperature(96.2)).toEqual({ score: 0, value: 96.2, valid: true });
    expect(scoreTemperature(99.5)).toEqual({ score: 0, value: 99.5, valid: true });

    expect(scoreTemperature(99.6)).toEqual({ score: 1, value: 99.6, valid: true });
    expect(scoreTemperature(100.9)).toEqual({ score: 1, value: 100.9, valid: true });

    expect(scoreTemperature(101.0)).toEqual({ score: 2, value: 101.0, valid: true });
    expect(scoreTemperature(104.1)).toEqual({ score: 2, value: 104.1, valid: true });
  });

  it("accepts valid numeric strings", () => {
    expect(scoreTemperature("99.6")).toEqual({ score: 1, value: 99.6, valid: true });
    expect(scoreTemperature("101.5")).toEqual({ score: 2, value: 101.5, valid: true });
  });

  it("scores 0 and marks invalid for non-numeric or missing temperatures", () => {
    const invalidInputs: unknown[] = [
      "TEMP_ERROR",
      "invalid",
      "",
      "  ",
      null,
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      0,
      -98.6,
    ];

    for (const input of invalidInputs) {
      expect(scoreTemperature(input), `input=${String(input)}`).toEqual({
        score: 0,
        value: null,
        valid: false,
      });
    }
  });
});

describe("scoreAge", () => {
  it("scores boundary values across age bands", () => {
    expect(scoreAge(0)).toEqual({ score: 0, valid: true });
    expect(scoreAge(39)).toEqual({ score: 0, valid: true });

    expect(scoreAge(40)).toEqual({ score: 1, valid: true });
    expect(scoreAge(52)).toEqual({ score: 1, valid: true });
    expect(scoreAge(65)).toEqual({ score: 1, valid: true });

    expect(scoreAge(66)).toEqual({ score: 2, valid: true });
    expect(scoreAge(95)).toEqual({ score: 2, valid: true });
  });

  it("accepts valid numeric strings", () => {
    expect(scoreAge("40")).toEqual({ score: 1, valid: true });
    expect(scoreAge("66")).toEqual({ score: 2, valid: true });
  });

  it("scores 0 and marks invalid for non-numeric or missing ages", () => {
    const invalidInputs: unknown[] = [
      "fifty-three",
      "unknown",
      "",
      null,
      undefined,
      Number.NaN,
      -1,
    ];

    for (const input of invalidInputs) {
      expect(scoreAge(input), `input=${String(input)}`).toEqual({
        score: 0,
        valid: false,
      });
    }
  });
});

describe("assessPatient and buildAlertLists", () => {
  it("classifies high-risk threshold at total score >= 4", () => {
    // Age 45 (1) + BP 120/80 (2) + Temp 98.6 (0) = 3 -> not high risk
    const scoreThree = assessPatient({
      patient_id: "DEMO001",
      age: 45,
      blood_pressure: "120/80",
      temperature: 98.6,
    });
    expect(scoreThree?.totalScore).toBe(3);
    expect(scoreThree?.isHighRisk).toBe(false);

    // Age 48 (1) + BP 145/92 (3) + Temp 98.1 (0) = 4 -> high risk
    const scoreFour = assessPatient({
      patient_id: "DEMO010",
      age: 48,
      blood_pressure: "145/92",
      temperature: 98.1,
    });
    expect(scoreFour?.totalScore).toBe(4);
    expect(scoreFour?.isHighRisk).toBe(true);
  });

  it("handles patients belonging to multiple alert lists and deduplicates IDs", () => {
    const patients: RawPatient[] = [
      // High risk + data quality issue (invalid temp still leaves age 1 + BP 3 = 4)
      { patient_id: "DEMO007", age: 41, blood_pressure: "150/95", temperature: "TEMP_ERROR" },
      // Fever + data quality issue (missing systolic/diastolic)
      { patient_id: "DEMO023", age: 54, blood_pressure: "150/", temperature: 99.7 },
      // Missing blood_pressure key entirely -> data quality issue
      { patient_id: "DEMO036", age: 47, temperature: 99.2 },
      // High risk + fever
      { patient_id: "DEMO008", age: 59, blood_pressure: "125/82", temperature: 102.3 },
      // Duplicate of DEMO008 should not appear twice
      { patient_id: "DEMO008", age: 59, blood_pressure: "125/82", temperature: 102.3 },
      // Healthy patient -> no alert lists
      { patient_id: "DEMO003", age: 34, blood_pressure: "110/70", temperature: 98.4 },
      // Malformed record without patient_id should be ignored
      { age: 70, blood_pressure: "160/100", temperature: 102.0 },
    ];

    expect(buildAlertLists(patients)).toEqual({
      high_risk_patients: ["DEMO007", "DEMO008"],
      fever_patients: ["DEMO023", "DEMO008"],
      data_quality_issues: ["DEMO007", "DEMO023", "DEMO036"],
    });
  });
});
