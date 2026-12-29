// Shared types, labels and physical constants for the Aetheron adaptive
// test-environment and UAV autonomy suite.

export type AirframeClass = 'multirotor' | 'fixed-wing' | 'vtol';
export type PropulsionType = 'electric' | 'hybrid' | 'gas';
export type MissionProfileId = 'hover-survey' | 'cargo-delivery' | 'perimeter-patrol' | 'long-endurance';
export type Status = 'ok' | 'warn' | 'fail' | 'na';
export type Severity = 'nominal' | 'elevated' | 'extreme';
export type ScenarioCategory = 'bench' | 'environment' | 'fault' | 'autonomy';

export type AutonomyState = 'NOMINAL' | 'RECOVERY' | 'ABORT' | 'LANDED';
export type FaultType = 'motor-out' | 'thrust-loss' | 'battery-sag' | 'thermal-derate';
export type GustAxis = 'cross' | 'head' | 'vertical';

export const AIRFRAME_LABELS: Record<AirframeClass, string> = {
  multirotor: 'Multirotor',
  'fixed-wing': 'Fixed-wing',
  vtol: 'VTOL',
};

export const PROPULSION_LABELS: Record<PropulsionType, string> = {
  electric: 'Electric',
  hybrid: 'Hybrid-electric',
  gas: 'Gas',
};

export const MISSION_LABELS: Record<MissionProfileId, string> = {
  'hover-survey': 'Hover survey',
  'cargo-delivery': 'Cargo delivery',
  'perimeter-patrol': 'Perimeter patrol',
  'long-endurance': 'Long endurance',
};

export const SEVERITY_LABELS: Record<Severity, string> = {
  nominal: 'Nominal',
  elevated: 'Elevated',
  extreme: 'Extreme',
};

export const CATEGORY_LABELS: Record<ScenarioCategory, string> = {
  bench: 'Bench test',
  environment: 'Environment',
  fault: 'Fault injection',
  autonomy: 'Autonomy rule',
};

export const STATE_LABELS: Record<AutonomyState, string> = {
  NOMINAL: 'Nominal',
  RECOVERY: 'Recovery',
  ABORT: 'Abort · controlled landing',
  LANDED: 'Landed',
};

export const FAULT_LABELS: Record<FaultType, string> = {
  'motor-out': 'Motor out',
  'thrust-loss': 'Partial thrust loss',
  'battery-sag': 'Battery sag',
  'thermal-derate': 'Cooling fault',
};

export const G = 9.80665;
export const RHO0 = 1.225;
export const FM: Record<PropulsionType, number> = { electric: 0.62, hybrid: 0.55, gas: 0.48 };
export const MOTOR_EFF = 0.84;
export const ESC_EFF = 0.95;
export const PROP_EFF = 0.72;
export const USABLE_FRACTION = 0.8;
export const PACK_C_RATING = 20;
export const AVIONICS_W = 12;
export const MOTOR_RTH_KW = 1.4;
export const MOTOR_CTH_JK = 55;
export const LD_RATIO = 12;
export const CL_MAX = 1.2;
export const RESERVE_SOC_PCT = 20;
export const DESERT_CELL_V = 3.25;

export function thermalLimitFor(propulsion: PropulsionType): number {
  if (propulsion === 'gas') return 200;
  if (propulsion === 'hybrid') return 125;
  return 115;
}

export function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

export function statusRank(status: Status): number {
  if (status === 'fail') return 3;
  if (status === 'warn') return 2;
  if (status === 'ok') return 1;
  return 0;
}

export function worstStatus(statuses: Status[]): Status {
  let worst: Status = 'na';
  for (const s of statuses) {
    if (statusRank(s) > statusRank(worst)) worst = s;
  }
  return worst;
}

export interface ProductInput {
  name: string;
  airframe: AirframeClass;
  propulsion: PropulsionType;
  motorCount: number;
  mtowKg: number;
  payloadKg: number;
  maxThrustPerMotorN: number;
  propDiameterIn: number;
  wingAreaM2: number;
  batteryCells: number;
  batteryMah: number;
  cruiseSpeedMs: number;
  enduranceMin: number;
  maxWindMs: number;
  ambientTempC: number;
  altitudeM: number;
  mission: MissionProfileId;
}

export interface RequirementCheck {
  id: string;
  label: string;
  value: string;
  limit: string;
  status: Status;
  note: string;
}

export interface Derived {
  airframe: AirframeClass;
  propulsion: PropulsionType;
  motorCount: number;
  weightN: number;
  payloadFraction: number;
  hoverThrustPerMotorN: number;
  cruiseThrustTotalN: number;
  maxThrustPerMotorSiteN: number;
  maxTotalThrustRatedN: number;
  maxTotalThrustSiteN: number;
  twrRated: number;
  twrSite: number;
  diskAreaM2: number;
  diskLoadingNm2: number;
  rho: number;
  densityRatio: number;
  voltageNominalV: number;
  packEnergyWh: number;
  usableEnergyWh: number;
  energyAutoSized: boolean;
  hoverPowerPerMotorW: number;
  totalHoverPowerW: number;
  cruisePowerW: number;
  endurancePowerW: number;
  hoverCurrentPerMotorA: number;
  peakCurrentPerMotorA: number;
  packPeakCurrentA: number;
  packMaxCurrentA: number;
  estimatedEnduranceMin: number;
  estimatedHoverEnduranceMin: number;
  heatPerMotorW: number;
  windingRiseC: number;
  estimatedWindingTempC: number;
  thermalLimitC: number;
  dragAreaM2: number;
  dragAtMaxWindN: number;
  tiltAtMaxWindDeg: number;
  wingLoadingNm2: number;
  stallSpeedMs: number;
  cruiseToStall: number;
  simCells: number;
  simCapacityMah: number;
  simNominalV: number;
  checks: RequirementCheck[];
  overall: Status;
}

export interface FaultSpec {
  type: FaultType;
  motorIndex: number;
  startS: number;
  /** motor-out: 1. thrust-loss: fraction of that motor's thrust (0..1). battery-sag: volts. thermal-derate: 0..1 cooling degradation. */
  magnitude: number;
}

export interface SimSettings {
  mission: MissionProfileId;
  durationS: number;
  windSteadyMs: number;
  gustPeakMs: number;
  gustStartS: number;
  gustRiseS: number;
  gustAxis: GustAxis;
  shear: boolean;
  fault: FaultSpec | null;
  ambientC: number;
  altitudeM: number;
  initialSocPct: number;
  seed: number;
}

export interface Stimulus {
  label: string;
  unit: string;
  points: { t: number; value: number }[];
}

export interface TestScenario {
  id: string;
  name: string;
  category: ScenarioCategory;
  flyable: boolean;
  severity: Severity;
  objective: string;
  durationS: number;
  parameters: { label: string; value: string }[];
  passCriteria: string[];
  stimulus: Stimulus;
  sim: SimSettings;
}

export interface SensorChannel {
  id: string;
  quantity: string;
  part: string;
  range: string;
  rateHz: number;
  qty: number;
  placement: string;
  purpose: string;
  unitCostUsd: number;
}

export interface SensorLayout {
  loadCell: { capacityKg: number; requiredN: number; safetyFactor: number; style: string };
  channels: SensorChannel[];
  totalChannels: number;
  aggregateRateHz: number;
  softwareCostUsd: number;
  hardwareCostUsd: number;
  contingencyUsd: number;
  totalUsd: number;
  mounting: string[];
  notes: string[];
  softwareNotes: string[];
}

export interface SimEvent {
  t: number;
  kind: 'info' | 'fault' | 'detect' | 'recover' | 'abort' | 'land';
  message: string;
  /** Time the triggering condition first appeared (fault start, limit crossing, reserve crossing). */
  externalTrigger?: number;
}

export interface TelemetrySample {
  t: number;
  altitudeM: number;
  altitudeCmdM: number;
  vzMs: number;
  thrustN: number;
  thrustCmdN: number;
  motorThrustN: number[];
  motorHealth: number[];
  currentA: number;
  voltageV: number;
  cellV: number;
  socPct: number;
  powerW: number;
  energyUsedWh: number;
  windingTempC: number;
  rollDeg: number;
  yawRateDps: number;
  windMs: number;
  gustMs: number;
  state: AutonomyState;
  residualPct: number;
  motorResidualPct: number;
  baseAltitudeM: number;
  baseThrustN: number;
  baseCurrentA: number;
  baseWindingTempC: number;
  baseRollDeg: number;
  baseAltitudeCmdM: number;
}

export interface SimSummary {
  detected: boolean;
  detectionTimeS: number | null;
  reactionTimeS: number | null;
  abortTriggered: boolean;
  abortTimeS: number | null;
  recovered: boolean;
  recoverTimeS: number | null;
  recoveredAtS: number | null;
  landed: boolean;
  landingTimeS: number | null;
  missionCompleted: boolean;
  finalState: AutonomyState;
  maxResidualPct: number;
  maxMotorResidualPct: number;
  maxAltitudeLossM: number;
  maxTiltDeg: number;
  maxYawRateDps: number;
  maxWindingTempC: number;
  minCellV: number;
  minSocPct: number;
  energyUsedWh: number;
  maxDescentRateMs: number;
}

export interface SimResult {
  id: 'live' | 'baseline';
  samples: TelemetrySample[];
  events: SimEvent[];
  summary: SimSummary;
}

export interface TwinResult {
  live: SimResult;
  baseline: SimResult;
}
