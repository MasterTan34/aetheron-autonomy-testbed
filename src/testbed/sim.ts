// Reduced-order UAV digital-twin simulator with an autonomy monitor.
// It runs two copies of the same mission: the actual vehicle (with the selected
// environment and fault injection) and a fault-free digital twin baseline.
import {
  AVIONICS_W,
  DESERT_CELL_V,
  ESC_EFF,
  FM,
  G,
  MOTOR_CTH_JK,
  MOTOR_EFF,
  MOTOR_RTH_KW,
  RESERVE_SOC_PCT,
  clamp,
  type AutonomyState,
  type ProductInput,
  type SimEvent,
  type SimResult,
  type SimSettings,
  type SimSummary,
  type TelemetrySample,
  type TwinResult,
} from './types';
import { airDensity, deriveRequirements } from './requirements';

export const DT = 0.05;
export const SAMPLE_EVERY = 2; // store telemetry at 10 Hz
const R_CELL_OHM = 0.0035;
const P_AVIONICS = AVIONICS_W;
const ABORT_DESCENT_MS = 2.0;
const FW_ABORT_DESCENT_MS = 2.2;
const RESIDUAL_PCT_LIMIT = 10;
const MOTOR_RESIDUAL_PCT_LIMIT = 12;
const DETECT_HOLD_S = 0.35;
const TILT_LIMIT_DEG = 42;
const RECOVERY_HOLD_S = 3;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function smoothstep(x: number): number {
  const u = clamp(x, 0, 1);
  return u * u * (3 - 2 * u);
}

function trapezoid(t: number, a: number, b: number, c: number, d: number): number {
  if (t <= a || t >= d) return 0;
  if (t < b) return 0.5 * (1 - Math.cos((Math.PI * (t - a)) / (b - a)));
  if (t <= c) return 1;
  return 0.5 * (1 + Math.cos((Math.PI * (t - c)) / (d - c)));
}

export function cruiseAltitude(product: ProductInput): number {
  if (product.airframe === 'fixed-wing') return 60;
  if (product.airframe === 'vtol') return 40;
  if (product.mission === 'cargo-delivery') return 25;
  return 15;
}

export function nominalMissionDurationS(product: ProductInput): number {
  if (product.mission === 'cargo-delivery') return 100;
  if (product.mission === 'perimeter-patrol') return 90;
  if (product.mission === 'long-endurance') return 90;
  return 80;
}

export function nominalSettings(product: ProductInput, seed = 42): SimSettings {
  const durationS = nominalMissionDurationS(product);
  return {
    mission: product.mission,
    durationS,
    windSteadyMs: Math.min(product.maxWindMs * 0.5, 6),
    gustPeakMs: 0,
    gustStartS: durationS * 0.4,
    gustRiseS: 1.2,
    gustAxis: 'cross',
    shear: false,
    fault: null,
    ambientC: product.ambientTempC,
    altitudeM: product.altitudeM,
    initialSocPct: 100,
    seed,
  };
}

/** Nominal altitude command for the mission. Ends at ground at t = duration. */
export function altitudeCommand(t: number, durationS: number, product: ProductInput): number {
  const alt = cruiseAltitude(product);
  const isFW = product.airframe === 'fixed-wing';
  const vzUp = isFW ? 4 : 3;
  const vzDn = isFW ? FW_ABORT_DESCENT_MS : ABORT_DESCENT_MS;
  const tClimb = alt / vzUp;
  const tLand = durationS - alt / vzDn;
  if (t <= 0) return 0;
  if (t <= tClimb) return alt * (t / tClimb);
  if (t >= tLand) return Math.max(0, alt * (1 - (t - tLand) / Math.max(durationS - tLand, 0.01)));
  const hold = Math.max(tLand - tClimb, 0.1);
  let a = alt;
  if (product.mission === 'hover-survey' && !isFW) {
    a -= 0.45 * alt * trapezoid(t, tClimb + 0.25 * hold, tClimb + 0.35 * hold, tClimb + 0.55 * hold, tClimb + 0.65 * hold);
  }
  if (product.mission === 'cargo-delivery' && !isFW) {
    a -= Math.max(alt - 6, 0) * trapezoid(t, tClimb + 0.3 * hold, tClimb + 0.38 * hold, tClimb + 0.52 * hold, tClimb + 0.6 * hold);
  }
  return a;
}

interface AxisNoise {
  noise: (t: number) => number;
  noiseDeg: (t: number) => number;
}

function makeNoise(seed: number): AxisNoise {
  const rng = mulberry32(seed ^ 0x9e3779b9);
  const ph = [rng() * Math.PI * 2, rng() * Math.PI * 2, rng() * Math.PI * 2, rng() * Math.PI * 2];
  return {
    noise: (t) =>
      0.55 * Math.sin(2 * Math.PI * 0.31 * t + ph[0]) +
      0.3 * Math.sin(2 * Math.PI * 0.73 * t + ph[1]) +
      0.15 * Math.sin(2 * Math.PI * 1.37 * t + ph[2]),
    noiseDeg: (t) => 0.6 * Math.sin(2 * Math.PI * 0.27 * t + ph[2]) + 0.4 * Math.sin(2 * Math.PI * 0.91 * t + ph[3]),
  };
}

function emptySummary(): SimSummary {
  return {
    detected: false,
    detectionTimeS: null,
    reactionTimeS: null,
    abortTriggered: false,
    abortTimeS: null,
    recovered: false,
    recoverTimeS: null,
    recoveredAtS: null,
    landed: false,
    landingTimeS: null,
    missionCompleted: false,
    finalState: 'NOMINAL',
    maxResidualPct: 0,
    maxMotorResidualPct: 0,
    maxAltitudeLossM: 0,
    maxTiltDeg: 0,
    maxYawRateDps: 0,
    maxWindingTempC: 0,
    minCellV: 99,
    minSocPct: 100,
    energyUsedWh: 0,
    maxDescentRateMs: 0,
  };
}

function summarize(result: SimResult, baseline?: SimResult): SimSummary {
  const s = emptySummary();
  const samples = result.samples;
  if (samples.length === 0) return s;
  const last = samples[samples.length - 1];
  s.finalState = last.state;
  s.maxWindingTempC = Math.max(...samples.map((x) => x.windingTempC));
  s.minSocPct = Math.min(...samples.map((x) => x.socPct));
  s.minCellV = Math.min(...samples.filter((x) => x.t > 0.3).map((x) => x.cellV));
  s.maxResidualPct = Math.max(...samples.map((x) => x.residualPct));
  s.maxMotorResidualPct = Math.max(...samples.map((x) => x.motorResidualPct));
  s.maxTiltDeg = Math.max(...samples.map((x) => x.rollDeg));
  s.maxYawRateDps = Math.max(...samples.map((x) => Math.abs(x.yawRateDps)));
  s.maxDescentRateMs = Math.max(...samples.map((x) => Math.max(0, -x.vzMs)));
  s.energyUsedWh = last.energyUsedWh;
  for (const e of result.events) {
    if (e.kind === 'detect' && s.detectionTimeS === null) s.detectionTimeS = e.t;
    if (e.kind === 'recover' && s.recoveredAtS === null) s.recoveredAtS = e.t;
    if (e.kind === 'abort') {
      s.abortTriggered = true;
      if (s.abortTimeS === null) s.abortTimeS = e.t;
    }
    if (e.kind === 'land' && s.landingTimeS === null) s.landingTimeS = e.t;
  }
  const detectEvent = result.events.find((e) => e.kind === 'detect');
  if (detectEvent && detectEvent.externalTrigger !== undefined) {
    s.reactionTimeS = Math.max(0, detectEvent.t - detectEvent.externalTrigger);
  }
  s.detected = s.detectionTimeS !== null;
  s.landed = s.landingTimeS !== null;
  s.missionCompleted = s.landed && !s.abortTriggered;
  s.recovered = result.events.some((e) => e.kind === 'recover') || (!s.abortTriggered && samples.some((x) => x.state === 'RECOVERY'));
  if (s.detectionTimeS !== null) {
    // Recovery time = detection to either recovery completion or safe touchdown.
    const endT = s.recoveredAtS ?? s.landingTimeS;
    s.recoverTimeS = endT !== null ? Math.max(0, endT - s.detectionTimeS) : null;
  }
  if (baseline) {
    let maxLoss = 0;
    for (let i = 0; i < samples.length && i < baseline.samples.length; i += 1) {
      maxLoss = Math.max(maxLoss, baseline.samples[i].altitudeM - samples[i].altitudeM);
    }
    s.maxAltitudeLossM = maxLoss;
  }
  return s;
}

export function simulate(product: ProductInput, settings: SimSettings, baseline = false): SimResult {
  const d = deriveRequirements(product);
  const cfg: SimSettings = baseline
    ? { ...settings, fault: null, gustPeakMs: 0, shear: false, ambientC: product.ambientTempC, initialSocPct: 100 }
    : settings;
  const n = d.motorCount;
  const m = product.mtowKg;
  const weightN = d.weightN;
  const isFW = product.airframe === 'fixed-wing';
  const isVtol = product.airframe === 'vtol';
  const rho = airDensity(cfg.altitudeM, cfg.ambientC);
  const sigma = rho / 1.225;
  const diskArea = d.diskAreaM2;
  const TmaxEff = product.maxThrustPerMotorN * sigma;
  const thermalLimit = d.thermalLimitC;
  const noise = makeNoise(cfg.seed);
  const tMax = cfg.durationS + 12;
  const steps = Math.ceil(tMax / DT);

  let alt = 0;
  let vz = 0;
  let soc = cfg.initialSocPct;
  let usedWh = 0;
  let temp = cfg.ambientC;
  let tiltLag = 0;
  let yawRate = 0;
  let state: AutonomyState = 'NOMINAL';
  let abortT = 0;
  let abortAlt = 0;
  let faultApplied = false;
  let rthFactor = 1;
  let sagV = 0;
  const motorEff: number[] = new Array(n).fill(1);
  let allocated = false;
  let residualTimer = 0;
  let recoverTimer = 0;
  let tempTriggerT: number | null = null;
  let reserveTriggerT: number | null = null;

  const events: SimEvent[] = [];
  const samples: TelemetrySample[] = [];
  const startState: SimSettings = cfg;
  events.push({
    t: 0,
    kind: 'info',
    message: `Mission start: ${product.name}, ${cfg.durationS.toFixed(0)} s profile, ${cfg.windSteadyMs.toFixed(1)} m/s steady wind, ${cfg.ambientC.toFixed(0)} °C, ${cfg.altitudeM.toFixed(0)} m site.`,
  });

  const cruiseT = isFW ? d.cruiseThrustTotalN : 0;
  const descentRate = isFW ? FW_ABORT_DESCENT_MS : ABORT_DESCENT_MS;
  const baseGustU = (t: number) => (cfg.gustPeakMs > 0 ? (t - cfg.gustStartS) / (2 * cfg.gustRiseS) : -1);

  const decideThrustResponse = (motorResidual: number): 'RECOVERY' | 'ABORT' => {
    const effSum = motorEff.reduce((a, b) => a + b, 0);
    const remainingCap = effSum * TmaxEff;
    if (isFW) {
      if (cfg.fault?.type === 'motor-out') return 'ABORT';
      return remainingCap > cruiseT * 1.05 ? 'RECOVERY' : 'ABORT';
    }
    if (remainingCap < weightN * 1.1) return 'ABORT';
    if (motorResidual > 50 && n < 6) return 'ABORT';
    return 'RECOVERY';
  };

  for (let step = 0; step < steps; step += 1) {
    const t = step * DT;
    const dt = DT;

    // 1. Fault injection.
    if (!faultApplied && startState.fault && t >= startState.fault.startS) {
      faultApplied = true;
      const f = startState.fault;
      const k = clamp(Math.round(f.motorIndex), 0, n - 1);
      if (f.type === 'motor-out') {
        motorEff[k] = clamp(1 - f.magnitude, 0, 1);
        events.push({ t, kind: 'fault', message: `Motor ${k + 1} lost (injected).` });
      } else if (f.type === 'thrust-loss') {
        motorEff[k] = clamp(1 - f.magnitude, 0, 1);
        events.push({ t, kind: 'fault', message: `Motor ${k + 1} thrust loss ${Math.round(f.magnitude * 100)}% (injected).` });
      } else if (f.type === 'battery-sag') {
        sagV = f.magnitude;
        events.push({ t, kind: 'fault', message: `Battery pack sag +${f.magnitude.toFixed(1)} V (injected).` });
      } else {
        rthFactor = 1 + 1.5 * f.magnitude;
        events.push({ t, kind: 'fault', message: `Motor cooling degraded: thermal resistance ×${rthFactor.toFixed(2)} (injected).` });
      }
    }

    // 2. Wind field: steady gradient, optional shear step, 1-cos gust, turbulence.
    const gustU = baseGustU(t);
    const gust = cfg.gustPeakMs > 0 && gustU > 0 && gustU < 1 ? cfg.gustPeakMs * 0.5 * (1 - Math.cos(2 * Math.PI * gustU)) : 0;
    const shearAdd = cfg.shear ? cfg.windSteadyMs * 0.3 * smoothstep((t - cfg.gustStartS) / 0.5) : 0;
    const steady = cfg.windSteadyMs * (1 + 0.012 * Math.max(0, alt - 2));
    const turb = 0.12 * Math.max(steady, 1.0) * noise.noise(t);
    const windTotal = Math.max(0, steady + shearAdd + gust + turb);

    // 3. Guidance and thrust command.
    const landed = state === 'LANDED';
    const altCmdNominal = altitudeCommand(t, cfg.durationS, product);
    const altCmdNext = altitudeCommand(t + dt, cfg.durationS, product);
    const vzFF = (altCmdNext - altCmdNominal) / dt;
    let altCmd = 0;
    let vzCmd = 0;
    let aCmd = 0;
    let thrustReq = 0;
    if (landed) {
      altCmd = 0;
    } else if (state === 'ABORT') {
      altCmd = Math.max(0, abortAlt - descentRate * (t - abortT));
      vzCmd = clamp(-descentRate + 0.6 * (altCmd - alt), -descentRate - 0.3, 0.8);
      if (isFW) {
        thrustReq = 0;
      } else {
        aCmd = clamp(2.0 * (vzCmd - vz), -2.5, 2.5);
        thrustReq = Math.max(0, m * (G + aCmd));
      }
    } else {
      altCmd = altCmdNominal;
      vzCmd = clamp(vzFF + 0.7 * (altCmd - alt), -4.5, 4.5);
      aCmd = clamp(1.8 * (vzCmd - vz), -4, 4);
      thrustReq = isFW ? Math.max(0, cruiseT + (m * aCmd) / 0.6) : Math.max(0, m * (G + aCmd));
    }

    // 4. Motor allocation. Before the first detection the controller assumes all
    // motors are healthy; after detection it reallocates across healthy motors.
    const effSum = motorEff.reduce((a, b) => a + b, 0);
    const motorCmd: number[] = new Array(n).fill(0);
    let thrustCmdN = 0;
    if (landed) {
      thrustCmdN = 0;
    } else if (allocated) {
      const cap = effSum * TmaxEff;
      const req = Math.min(thrustReq, cap * 0.97);
      const per = effSum > 0 ? req / cap : 0;
      for (let i = 0; i < n; i += 1) motorCmd[i] = motorEff[i] > 0.02 ? Math.min(1, per) : 0;
      thrustCmdN = per <= 1 ? req : cap;
    } else {
      const per = clamp(thrustReq / (n * TmaxEff), 0, 1);
      for (let i = 0; i < n; i += 1) motorCmd[i] = per;
      thrustCmdN = n * per * TmaxEff;
    }
    const motorThrust = motorCmd.map((u, i) => u * TmaxEff * motorEff[i]);
    const thrust = motorThrust.reduce((a, b) => a + b, 0);
    const residualPct = thrustCmdN > 0.5 ? ((thrustCmdN - thrust) / thrustCmdN) * 100 : 0;
    let motorResidualPct = 0;
    for (let i = 0; i < n; i += 1) {
      if (motorCmd[i] > 0.01) motorResidualPct = Math.max(motorResidualPct, (1 - motorEff[i]) * 100);
    }

    // 5. Electrical power, current and voltage.
    let pLiftW = 0;
    for (let i = 0; i < n; i += 1) {
      if (motorThrust[i] > 0) pLiftW += Math.pow(motorThrust[i], 1.5) / Math.sqrt(2 * rho * diskArea) / FM[product.propulsion] / (MOTOR_EFF * ESC_EFF);
    }
    const wingBorne = isVtol && !landed && state !== 'ABORT' && t > 0.2 * cfg.durationS;
    const vtolFactor = wingBorne ? clamp(d.cruisePowerW / Math.max(d.totalHoverPowerW, 1), 0.12, 1) : 1;
    // Fixed-wing profile power dominates and scales with throttle (thrust / cruise drag).
    const pElec = landed
      ? P_AVIONICS
      : isFW
        ? Math.max(0, d.cruisePowerW * (thrust / Math.max(cruiseT, 0.1))) + P_AVIONICS
        : pLiftW * vtolFactor + P_AVIONICS;
    const iGuess = pElec / d.simNominalV;
    const cellV = clamp(3.30 + 0.9 * (clamp(soc, 0, 100) / 100) - iGuess * R_CELL_OHM - sagV / d.simCells, 2.5, 4.3);
    const voltageV = cellV * d.simCells;
    const currentA = pElec / Math.max(voltageV, 1);

    // 6. Autonomy monitor: detection and response.
    if (!landed) {
      const f = startState.fault;
      const thrustFaultActive = faultApplied && f !== null && (f.type === 'motor-out' || f.type === 'thrust-loss');
      // Trigger times for faults that are detected by a sensor threshold.
      if (temp > thermalLimit && tempTriggerT === null) tempTriggerT = t;
      if (soc <= RESERVE_SOC_PCT && reserveTriggerT === null) reserveTriggerT = t;

      let faultMsg: string | null = null;
      let response: 'RECOVERY' | 'ABORT' | null = null;
      let externalTrigger: number | undefined;

      if (state === 'NOMINAL') {
        if (residualPct > RESIDUAL_PCT_LIMIT || motorResidualPct > MOTOR_RESIDUAL_PCT_LIMIT) residualTimer += dt;
        else residualTimer = Math.max(0, residualTimer - dt * 2);
        if (residualTimer >= DETECT_HOLD_S) {
          faultMsg = `Thrust anomaly (${Math.max(residualPct, motorResidualPct).toFixed(0)}% below command).`;
          response = decideThrustResponse(Math.max(residualPct, motorResidualPct));
          if (thrustFaultActive && f) externalTrigger = f.startS;
          residualTimer = 0;
        }
        if (!faultMsg && temp > thermalLimit && t > 1) {
          faultMsg = `Winding temperature ${temp.toFixed(0)} °C above ${thermalLimit} °C limit.`;
          response = 'ABORT';
          externalTrigger = tempTriggerT ?? t;
        }
        if (!faultMsg && soc <= RESERVE_SOC_PCT && t > 0.5) {
          faultMsg = `Battery reserve: ${Math.max(0, soc).toFixed(0)}% state of charge.`;
          response = 'ABORT';
          externalTrigger = reserveTriggerT ?? t;
        }
        if (!faultMsg && Math.abs(tiltLag) > TILT_LIMIT_DEG) {
          faultMsg = `Tilt ${Math.abs(tiltLag).toFixed(0)}° above ${TILT_LIMIT_DEG}° limit.`;
          response = 'ABORT';
        }
        if (!faultMsg && cellV < DESERT_CELL_V && t > 0.5) {
          faultMsg = `Cell voltage ${cellV.toFixed(2)} V below ${DESERT_CELL_V} V.`;
          response = 'ABORT';
        }
      } else if (state === 'RECOVERY') {
        // Escalate if a new hard limit is crossed while recovering.
        if (temp > thermalLimit + 8) {
          faultMsg = `Winding temperature ${temp.toFixed(0)} °C past the ${thermalLimit} °C limit during recovery.`;
          response = 'ABORT';
          externalTrigger = t;
        } else if (soc <= RESERVE_SOC_PCT) {
          faultMsg = `Battery reserve reached during recovery (${Math.max(0, soc).toFixed(0)}% SOC).`;
          response = 'ABORT';
          externalTrigger = reserveTriggerT ?? t;
        } else if (Math.abs(tiltLag) > TILT_LIMIT_DEG) {
          faultMsg = `Tilt ${Math.abs(tiltLag).toFixed(0)}° during recovery.`;
          response = 'ABORT';
          externalTrigger = t;
        }
      }

      if (faultMsg && response) {
        events.push({
          t,
          kind: 'detect',
          externalTrigger,
          message: `${faultMsg} ${response === 'ABORT' ? 'Action: ABORT, controlled landing.' : 'Action: RECOVERY, reallocate to healthy motors.'}`,
        });
        if (response === 'ABORT') {
          state = 'ABORT';
          abortT = t;
          abortAlt = Math.max(alt, 0.5);
          events.push({ t, kind: 'abort', message: 'Autonomy abort: controlled descent started.' });
        } else {
          state = 'RECOVERY';
          recoverTimer = 0;
        }
        allocated = true;
        residualTimer = 0;
      } else if (state === 'RECOVERY') {
        const stable = Math.abs(residualPct) <= 4 && motorResidualPct <= 4 && temp <= thermalLimit && soc > RESERVE_SOC_PCT;
        if (stable) recoverTimer += dt;
        else recoverTimer = 0;
        if (recoverTimer >= RECOVERY_HOLD_S) {
          state = 'NOMINAL';
          events.push({ t, kind: 'recover', message: 'Fault isolated and compensated. Control returned to nominal mission.' });
          recoverTimer = 0;
        }
      }
    }

    // 7. Integrate vehicle, battery and motor thermal state.
    if (!landed) {
      let a: number;
      if (isFW) {
        // Fixed-wing altitude is controlled through the flight path; thrust loss is
        // seen in the thrust residual and handled by reallocation or glide abort.
        const lim = state === 'ABORT' ? 2.2 : 4;
        a = clamp(1.8 * (vzCmd - vz), -lim, lim);
      } else {
        a = (thrust - weightN) / m - 0.08 * vz * Math.abs(vz);
      }
      vz += a * dt;
      alt += vz * dt;
      if (alt <= 0) {
        alt = 0;
        vz = 0;
      }
    }
    usedWh += (pElec * dt) / 3600;
    soc = cfg.initialSocPct - (100 * usedWh) / Math.max(d.usableEnergyWh, 1e-6);
    const heatPerMotorW = ((pElec - P_AVIONICS) / n) * (1 - MOTOR_EFF);
    temp += ((heatPerMotorW * MOTOR_RTH_KW * rthFactor - (temp - cfg.ambientC)) / MOTOR_CTH_JK) * dt;

    // 8. Attitude and yaw response.
    const crossFactor = cfg.gustAxis === 'cross' ? 1 : cfg.gustAxis === 'head' ? 0.4 : 0.2;
    const windCross = windTotal * crossFactor;
    const tiltTarget = clamp((Math.atan2(0.5 * rho * d.dragAreaM2 * windCross * windCross, weightN) * 180) / Math.PI, 0, 48);
    tiltLag += (tiltTarget - tiltLag) * Math.min(1, dt / 0.8);
    if (!isFW && state === 'ABORT') tiltLag += (Math.min(tiltTarget, 18) - tiltLag) * Math.min(1, dt / 1.2);
    let roll = tiltLag + 0.9 * noise.noiseDeg(t) * (isFW ? 1.3 : 1);
    const fNow = startState.fault;
    const preDetectFault = faultApplied && !allocated && !landed && fNow !== null && (fNow.type === 'motor-out' || fNow.type === 'thrust-loss');
    if (preDetectFault && fNow) roll += 5 * fNow.magnitude;
    if (landed) roll = 0;
    if (preDetectFault && fNow) {
      yawRate = (n <= 4 ? 150 : 30) * fNow.magnitude * (fNow.motorIndex % 2 === 0 ? 1 : -1);
    } else {
      yawRate *= Math.exp(-dt / 0.6);
    }

    // 9. Touchdown and mission completion.
    if (!landed) {
      const nominalDone = altCmdNext <= 0.05 && t > 0.5 * cfg.durationS;
      const touched = state === 'ABORT' ? alt <= 0.05 : nominalDone && alt <= 0.12;
      if (touched) {
        const wasAbort = abortT > 0;
        state = 'LANDED';
        alt = 0;
        vz = 0;
        events.push({
          t,
          kind: 'land',
          message: wasAbort ? 'Touchdown after abort. Vehicle is on the ground.' : 'Touchdown. Mission complete.',
        });
      }
    }

    // 10. Record telemetry at 10 Hz.
    if (step % SAMPLE_EVERY === 0) {
      samples.push({
        t,
        altitudeM: alt,
        altitudeCmdM: altCmd,
        vzMs: vz,
        thrustN: thrust,
        thrustCmdN,
        motorThrustN: motorThrust,
        motorHealth: motorEff.slice(),
        currentA,
        voltageV,
        cellV,
        socPct: soc,
        powerW: pElec,
        energyUsedWh: usedWh,
        windingTempC: temp,
        rollDeg: roll,
        yawRateDps: yawRate,
        windMs: windTotal,
        gustMs: gust,
        state,
        residualPct,
        motorResidualPct,
        baseAltitudeM: 0,
        baseThrustN: 0,
        baseCurrentA: 0,
        baseWindingTempC: 0,
        baseRollDeg: 0,
        baseAltitudeCmdM: 0,
      });
    }
    if (state === 'LANDED' && t > cfg.durationS + 1.5) break;
  }

  const result: SimResult = {
    id: baseline ? 'baseline' : 'live',
    samples,
    events,
    summary: emptySummary(),
  };
  result.summary = summarize(result);
  return result;
}

/** Run the actual vehicle and the fault-free digital twin for one scenario. */
export function runTwin(product: ProductInput, settings: SimSettings): TwinResult {
  const live = simulate(product, settings, false);
  const baseline = simulate(product, settings, true);
  for (let i = 0; i < live.samples.length; i += 1) {
    const b = baseline.samples[Math.min(i, baseline.samples.length - 1)];
    const s = live.samples[i];
    s.baseAltitudeM = b.altitudeM;
    s.baseThrustN = b.thrustN;
    s.baseCurrentA = b.currentA;
    s.baseWindingTempC = b.windingTempC;
    s.baseRollDeg = b.rollDeg;
    s.baseAltitudeCmdM = b.altitudeCmdM;
  }
  live.summary = summarize(live, baseline);
  return { live, baseline };
}
