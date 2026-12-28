import type {
  AlertLists,
  BloodPressureReading,
  CategoryScore,
  PatientAssessment,
  RawPatient,
  TemperatureScore,
} from "./types.js";

const POSITIVE_NUMBER_PATTERN = /^\d+(\.\d+)?$/;
const SIGNED_NUMBER_PATTERN = /^-?\d+(\.\d+)?$/;

export function parseNumericValue(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed === "" || !SIGNED_NUMBER_PATTERN.test(trimmed)) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

export function parseBloodPressure(raw: unknown): BloodPressureReading | null {
  if (typeof raw !== "string") {
    return null;
  }

  const trimmed = raw.trim();
  if (trimmed === "") {
    return null;
  }

  const parts = trimmed.split("/");
  if (parts.length !== 2) {
    return null;
  }

  const systolicRaw = parts[0]?.trim() ?? "";
  const diastolicRaw = parts[1]?.trim() ?? "";

  if (
    !POSITIVE_NUMBER_PATTERN.test(systolicRaw) ||
    !POSITIVE_NUMBER_PATTERN.test(diastolicRaw)
  ) {
    return null;
  }

  const systolic = Number(systolicRaw);
  const diastolic = Number(diastolicRaw);

  if (
    !Number.isFinite(systolic) ||
    !Number.isFinite(diastolic) ||
    systolic <= 0 ||
    diastolic <= 0
  ) {
    return null;
  }

  return { systolic, diastolic };
}

export function scoreBloodPressure(raw: unknown): CategoryScore {
  const reading = parseBloodPressure(raw);
  if (!reading) {
    return { score: 0, valid: false };
  }

  const { systolic, diastolic } = reading;

  // Evaluate from highest stage down so mismatched systolic/diastolic readings take the higher stage.
  if (systolic >= 140 || diastolic >= 90) {
    return { score: 3, valid: true };
  }
  if (systolic >= 130 || diastolic >= 80) {
    return { score: 2, valid: true };
  }
  if (systolic >= 120 && diastolic < 80) {
    return { score: 1, valid: true };
  }
  return { score: 0, valid: true };
}

export function scoreTemperature(raw: unknown): TemperatureScore {
  const value = parseNumericValue(raw);
  if (value === null || value <= 0) {
    return { score: 0, value: null, valid: false };
  }

  if (value >= 101.0) {
    return { score: 2, value, valid: true };
  }
  if (value >= 99.6) {
    return { score: 1, value, valid: true };
  }
  return { score: 0, value, valid: true };
}

export function scoreAge(raw: unknown): CategoryScore {
  const value = parseNumericValue(raw);
  if (value === null || value < 0) {
    return { score: 0, valid: false };
  }

  if (value > 65) {
    return { score: 2, valid: true };
  }
  if (value >= 40) {
    return { score: 1, valid: true };
  }
  return { score: 0, valid: true };
}

export function assessPatient(patient: RawPatient): PatientAssessment | null {
  if (typeof patient.patient_id !== "string") {
    return null;
  }

  const patientId = patient.patient_id.trim();
  if (patientId === "") {
    return null;
  }

  const bloodPressure = scoreBloodPressure(patient.blood_pressure);
  const temperature = scoreTemperature(patient.temperature);
  const age = scoreAge(patient.age);
  const totalScore = bloodPressure.score + temperature.score + age.score;

  return {
    patientId,
    bloodPressure,
    temperature,
    age,
    totalScore,
    isHighRisk: totalScore >= 4,
    hasFever: temperature.valid && temperature.value !== null && temperature.value >= 99.6,
    hasDataQualityIssue: !bloodPressure.valid || !temperature.valid || !age.valid,
  };
}

export function buildAlertLists(patients: RawPatient[]): AlertLists {
  const highRisk: string[] = [];
  const fever: string[] = [];
  const dataQuality: string[] = [];
  const seen = new Set<string>();

  for (const patient of patients) {
    const assessment = assessPatient(patient);
    if (!assessment || seen.has(assessment.patientId)) {
      continue;
    }

    seen.add(assessment.patientId);

    if (assessment.isHighRisk) {
      highRisk.push(assessment.patientId);
    }
    if (assessment.hasFever) {
      fever.push(assessment.patientId);
    }
    if (assessment.hasDataQualityIssue) {
      dataQuality.push(assessment.patientId);
    }
  }

  return {
    high_risk_patients: highRisk,
    fever_patients: fever,
    data_quality_issues: dataQuality,
  };
}
