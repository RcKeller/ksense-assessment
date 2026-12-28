export interface RawPatient {
  patient_id?: unknown;
  name?: unknown;
  age?: unknown;
  gender?: unknown;
  blood_pressure?: unknown;
  temperature?: unknown;
  visit_date?: unknown;
  diagnosis?: unknown;
  medications?: unknown;
}

export interface BloodPressureReading {
  systolic: number;
  diastolic: number;
}

export interface CategoryScore {
  score: number;
  valid: boolean;
}

export interface TemperatureScore extends CategoryScore {
  value: number | null;
}

export interface PatientAssessment {
  patientId: string;
  bloodPressure: CategoryScore;
  temperature: TemperatureScore;
  age: CategoryScore;
  totalScore: number;
  isHighRisk: boolean;
  hasFever: boolean;
  hasDataQualityIssue: boolean;
}

export interface AlertLists {
  high_risk_patients: string[];
  fever_patients: string[];
  data_quality_issues: string[];
}

export interface SubmissionResponse {
  success: boolean;
  message: string;
  results?: {
    score: number;
    percentage: number;
    status: string;
    breakdown?: Record<
      string,
      {
        score: number;
        max: number;
        correct: number;
        submitted: number;
        matches: number;
      }
    >;
    feedback?: {
      strengths?: string[];
      issues?: string[];
    };
    attempt_number?: number;
    remaining_attempts?: number;
  };
}
