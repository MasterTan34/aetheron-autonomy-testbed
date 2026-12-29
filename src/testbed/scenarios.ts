// Product-specific virtual test scenarios and physical test-stand sensor layout.
// Both are generated from the derived requirements only, so a changed product
// gives a new test matrix and a new rig without hand editing.
import {
  CATEGORY_LABELS,
  SEVERITY_LABELS,
  clamp,
  type Derived,
  type ProductInput,
  type SensorChannel,
  type SensorLayout,
  type SimSettings,
  type Stimulus,
  type TestScenario,
} from './types';
import { airDensity, deriveRequirements, rotorElectricPowerW, windTiltDeg } from './requirements';
import { altitudeCommand, cruiseAltitude, nominalSettings } from './sim';

const LOAD_CELL_KG = [5, 10, 20, 30, 50, 100, 200, 500];
const LOAD_CELL_USD = [22, 25, 32, 38, 55, 95, 160, 320];

export interface LoadCellChoice {
  capacityKg: number;
  requiredN: number;
  safetyFactor: number;
  costUsd: number;
}

export function selectLoadCell(maxThrustPerMotorN: number, safetyFactor = 1.5): LoadCellChoice {
  const requiredN = maxThrustPerMotorN * safetyFactor;
  const neededKg = requiredN / 9.80665;
  for (let i = 0; i < LOAD_CELL_KG.length; i += 1) {
    if (LOAD_CELL_KG[i] + 1e-9 >= neededKg) {
      return { capacityKg: LOAD_CELL_KG[i], requiredN, safetyFactor, costUsd: LOAD_CELL_USD[i] };
    }
  }
  const last = LOAD_CELL_KG.length - 1;
  return { capacityKg: LOAD_CELL_KG[last], requiredN, safetyFactor, costUsd: LOAD_CELL_USD[last] };
}

function line(points: { t: number; value: number }[]): Stimulus['points'] {
  return points;
}

function throttleSweepStimulus(): Stimulus {
  const pts: { t: number; value: number }[] = [];
  for (let t = 0; t <= 42; t += 0.5) {
    let value = 0;
    if (t >= 2 && t <= 22) value = Math.min(100, Math.round(((t - 2) / 2) * 10) * 10);
    else if (t > 22 && t <= 32) value = 100;
    else if (t > 32) value = Math.max(0, 100 - (t - 32) * 12.5);
    pts.push({ t, value });
  }
  return { label: 'Throttle command', unit: '%', points: line(pts) };
}

function windStimulus(steady: number, gustPeak: number, gustStart: number, rise: number, shear: boolean, duration: number): Stimulus {
  const pts: { t: number; value: number }[] = [];
  for (let t = 0; t <= duration; t += 0.5) {
    const u = gustPeak > 0 ? (t - gustStart) / (2 * rise) : -1;
    const gust = u > 0 && u < 1 ? gustPeak * 0.5 * (1 - Math.cos(2 * Math.PI * u)) : 0;
    const shearAdd = shear ? steady * 0.2 * clamp((t - gustStart) / 0.5, 0, 1) : 0;
    pts.push({ t, value: steady + shearAdd + gust });
  }
  return { label: 'Wind speed at vehicle', unit: 'm/s', points: pts };
}

export function buildVirtualTests(product: ProductInput, d: Derived): TestScenario[] {
  const n = d.motorCount;
  const base = nominalSettings(product);
  const D = base.durationS;
  const isFW = product.airframe === 'fixed-wing';
  const limit = d.thermalLimitC;
  const siteG = d.maxThrustPerMotorSiteN;
  const tests: TestScenario[] = [];

  // 1. Bench static thrust sweep.
  const peakCurrent = d.peakCurrentPerMotorA;
  tests.push({
    id: 'static-thrust-sweep',
    name: 'Static thrust sweep (bench)',
    category: 'bench',
    flyable: false,
    severity: 'nominal',
    objective: 'Measure thrust, current, RPM and winding temperature at 10% throttle steps from idle to full power on the instrumented stand.',
    durationS: 60,
    parameters: [
      { label: 'Rated thrust per motor', value: `${product.maxThrustPerMotorN.toFixed(1)} N` },
      { label: 'Predicted peak current', value: `${peakCurrent.toFixed(1)} A at ${d.simNominalV.toFixed(1)} V` },
      { label: 'Load cell capacity', value: `±${selectLoadCell(product.maxThrustPerMotorN).capacityKg} kg` },
      { label: 'Throttle steps', value: '0 → 100% in 10% steps, hold 10 s at full power' },
      { label: 'Rotor', value: `${product.propDiameterIn.toFixed(1)} in, ${n} motor${n === 1 ? '' : 's'}` },
    ],
    passCriteria: [
      `Peak measured thrust ≥ ${(0.9 * product.maxThrustPerMotorN).toFixed(1)} N (90% of ${product.maxThrustPerMotorN.toFixed(1)} N rating)`,
      'Thrust rises smoothly with throttle; no step drop larger than 5% between steps',
      `Winding temperature stays ≤ ${limit} °C through the 10 s full-power hold`,
      'Vibration stays below the accelerometer limit from the generated rig checklist',
    ],
    stimulus: throttleSweepStimulus(),
    sim: base,
  });

  // 2. Bench thermal soak.
  const soakAmbient = clamp(product.ambientTempC + 15, -20, 55);
  const soakDuration = 240;
  const soakRise = d.windingRiseC;
  const soakPoints: { t: number; value: number }[] = [];
  for (let t = 0; t <= soakDuration; t += 4) {
    soakPoints.push({ t, value: soakAmbient + soakRise * (1 - Math.exp(-t / 77)) });
  }
  tests.push({
    id: 'thermal-soak',
    name: 'Thermal soak at sustained load (bench)',
    category: 'bench',
    flyable: false,
    severity: 'elevated',
    objective: 'Hold the endurance power setting in a hot chamber (or with a heat lamp) until winding temperature stabilises, and check the margin to the insulation limit.',
    durationS: soakDuration,
    parameters: [
      { label: 'Soak ambient', value: `${soakAmbient.toFixed(0)} °C (site + 15 °C)` },
      { label: 'Load', value: `${d.endurancePowerW.toFixed(0)} W total (${(d.endurancePowerW / n).toFixed(0)} W per motor)` },
      { label: 'Steady winding estimate', value: `${(soakAmbient + soakRise).toFixed(0)} °C` },
      { label: 'Insulation limit', value: `${limit} °C` },
      { label: 'Thermal time constant', value: `${(1.4 * 55).toFixed(0)} s (R × C)` },
    ],
    passCriteria: [
      `Stabilised winding temperature ≤ ${limit} °C at ${soakAmbient.toFixed(0)} °C ambient`,
      'Temperature change less than 1 °C/min over the final 2 minutes (no thermal runaway)',
      'ESC and pack temperatures stay below 60 °C',
    ],
    stimulus: { label: 'Estimated winding temperature', unit: '°C', points: soakPoints },
    sim: base,
  });

  // 3. Wind shear and crosswind gust.
  const steady = clamp(product.maxWindMs * 0.5, 2, 8);
  const gustPeak = Math.max(6, Math.round(product.maxWindMs * 1.2));
  const gustStart = D * 0.35;
  const shearRise = 1.2;
  const shearRho = airDensity(base.altitudeM, base.ambientC);
  const predictedTilt = windTiltDeg(d.weightN, d.dragAreaM2, steady * 1.2 + gustPeak, shearRho);
  const windSim: SimSettings = { ...base, windSteadyMs: steady, gustPeakMs: gustPeak, gustStartS: gustStart, gustRiseS: shearRise, gustAxis: 'cross', shear: true };
  tests.push({
    id: 'wind-shear',
    name: `Crosswind shear + ${gustPeak} m/s gust`,
    category: 'environment',
    flyable: true,
    severity: gustPeak >= 1.5 * product.maxWindMs ? 'extreme' : 'elevated',
    objective: 'A shear layer steps the steady wind up by 20% and a 1-cos crosswind gust hits the vehicle in cruise. The controller must hold altitude and recover attitude.',
    durationS: D,
    parameters: [
      { label: 'Steady wind', value: `${steady.toFixed(1)} m/s` },
      { label: 'Shear step', value: `+${(steady * 0.2).toFixed(1)} m/s over 0.5 s at t = ${gustStart.toFixed(0)} s` },
      { label: 'Gust', value: `${gustPeak} m/s, 1-cos, ${(2 * shearRise).toFixed(1)} s duration` },
      { label: 'Predicted peak tilt', value: `${predictedTilt.toFixed(0)}°` },
      { label: 'Rated wind', value: `${product.maxWindMs.toFixed(0)} m/s` },
    ],
    passCriteria: [
      `Peak tilt ≤ 40° (reduced-order prediction ${predictedTilt.toFixed(0)}°; abort rule at 42°)`,
      'Altitude loss against the digital twin ≤ 3 m',
      'Settles within 4 s after the gust; no abort',
    ],
    stimulus: windStimulus(steady, gustPeak, gustStart, shearRise, true, D),
    sim: windSim,
  });

  // 4. Motor-out in cruise.
  const motorStart = D * 0.4;
  const remainingN = Math.max(n - 1, 0);
  const remainingCap = remainingN * siteG;
  const abortExpected = isFW || n < 6 || remainingCap < 1.15 * d.weightN;
  const motorOutSim: SimSettings = {
    ...base,
    fault: { type: 'motor-out', motorIndex: 0, startS: motorStart, magnitude: 1 },
  };
  const motorOutPts: { t: number; value: number }[] = [];
  for (let t = 0; t <= D; t += 0.5) motorOutPts.push({ t, value: t >= motorStart ? 0 : 100 });
  tests.push({
    id: 'motor-out',
    name: 'Motor-out in cruise',
    category: 'fault',
    flyable: true,
    severity: 'extreme',
    objective: 'Motor 1 loses all thrust at 40% of the mission. The autonomy monitor must detect the thrust anomaly, isolate the motor and either reallocate or abort to a controlled landing.',
    durationS: D,
    parameters: [
      { label: 'Fault', value: `Motor 1, 100% thrust loss at t = ${motorStart.toFixed(0)} s` },
      { label: 'Motors', value: `${n} total, ${remainingN} remaining` },
      { label: 'Remaining thrust capacity', value: `${remainingCap.toFixed(1)} N vs ${d.weightN.toFixed(1)} N weight` },
      { label: 'Detect threshold', value: '>10% total or >12% per-motor thrust residual for 0.35 s' },
      { label: 'Expected response', value: abortExpected ? 'ABORT: controlled landing' : 'RECOVERY: reallocate and continue' },
    ],
    passCriteria: abortExpected
      ? [
          'Detect within 0.5 s of the thrust loss',
          'Abort and land under control; descent rate ≤ 2.5 m/s',
          'Touchdown within 32 s of the fault; no loss of attitude beyond 40°',
        ]
      : [
          'Detect within 0.5 s of the thrust loss',
          `Reallocate across ${remainingN} remaining motors and hold altitude within ±2 m of the twin`,
          'Mission completes without abort; thrust residual returns below 5%',
        ],
    stimulus: { label: 'Motor 1 thrust capability', unit: '%', points: motorOutPts },
    sim: motorOutSim,
  });

  // 5. Partial thrust loss.
  const partialIndex = Math.min(1, n - 1);
  const partialStart = D * 0.35;
  const partialMag = 0.4;
  const partialSim: SimSettings = {
    ...base,
    fault: { type: 'thrust-loss', motorIndex: partialIndex, startS: partialStart, magnitude: partialMag },
  };
  const partialPts: { t: number; value: number }[] = [];
  for (let t = 0; t <= D; t += 0.5) partialPts.push({ t, value: t >= partialStart ? 100 * (1 - partialMag) : 100 });
  tests.push({
    id: 'partial-thrust-loss',
    name: `Partial thrust loss on motor ${partialIndex + 1} (${Math.round(partialMag * 100)}%)`,
    category: 'fault',
    flyable: true,
    severity: 'elevated',
    objective: 'A damaged propeller or failing ESC removes 40% of one motor\'s thrust. The monitor must catch the per-motor residual and trim the healthy motors.',
    durationS: D,
    parameters: [
      { label: 'Fault', value: `Motor ${partialIndex + 1}, ${Math.round(partialMag * 100)}% thrust loss at t = ${partialStart.toFixed(0)} s` },
      { label: 'Total thrust step', value: `${((partialMag / n) * 100).toFixed(1)}% of weight` },
      { label: 'Per-motor residual', value: `${Math.round(partialMag * 100)}% (above 12% threshold)` },
      { label: 'Recovery capacity', value: `${(n - partialMag) * siteG >= (isFW ? d.cruiseThrustTotalN * 1.05 : d.weightN * 1.1) ? 'sufficient' : 'insufficient'}` },
    ],
    passCriteria: [
      'Detect within 1.0 s of the thrust loss',
      'Thrust residual returns below 5% after reallocation',
      'Altitude loss against the digital twin ≤ 3 m; mission completes without abort',
    ],
    stimulus: { label: `Motor ${partialIndex + 1} thrust capability`, unit: '%', points: partialPts },
    sim: partialSim,
  });

  // 6. Battery reserve abort.
  const reserveSoc = 20.5;
  const reserveSim: SimSettings = { ...base, initialSocPct: reserveSoc };
  const reservePts: { t: number; value: number }[] = [];
  for (let t = 0; t <= D; t += 1) reservePts.push({ t, value: Math.max(0, reserveSoc * (1 - t / (D * 0.9))) });
  tests.push({
    id: 'battery-reserve',
    name: 'Low-battery reserve abort',
    category: 'autonomy',
    flyable: true,
    severity: 'elevated',
    objective: 'The pack starts at 20.5% state of charge, just above the reserve. The autonomy rule must detect the 20% reserve, abort the mission and land before cell voltage reaches the 3.25 V floor.',
    durationS: D,
    parameters: [
      { label: 'Starting state of charge', value: `${reserveSoc}%` },
      { label: 'Reserve threshold', value: '20% SOC' },
      { label: 'Usable energy', value: `${d.usableEnergyWh.toFixed(1)} Wh` },
      { label: 'Estimated hover endurance', value: `${d.estimatedEnduranceMin.toFixed(1)} min` },
      { label: 'Cell floor', value: '3.25 V per cell' },
    ],
    passCriteria: [
      'Reserve detected at or before 20% state of charge',
      'Abort to controlled landing; touchdown before cell voltage drops below 3.25 V',
      'No abrupt thrust cut: descent rate ≤ 2.5 m/s',
    ],
    stimulus: { label: 'State of charge', unit: '%', points: reservePts },
    sim: reserveSim,
  });

  // 7. Hot-and-high density altitude.
  const hotAlt = product.altitudeM + 1500;
  const hotTemp = 42;
  const hotRho = airDensity(hotAlt, hotTemp);
  const hotSigma = hotRho / 1.225;
  const hotTwr = d.maxTotalThrustRatedN * hotSigma / d.weightN;
  const hotSim: SimSettings = { ...base, altitudeM: hotAlt, ambientC: hotTemp };
  const hotPts: { t: number; value: number }[] = [];
  for (let t = 0; t <= D; t += 5) hotPts.push({ t, value: hotSigma * 100 });
  tests.push({
    id: 'hot-and-high',
    name: 'Hot-and-high density altitude',
    category: 'environment',
    flyable: true,
    severity: hotTwr < 1.6 && !isFW ? 'extreme' : 'elevated',
    objective: 'Move the mission to +1500 m and 42 °C. Thin, hot air cuts thrust and cooling margin; the test checks that the mission still completes.',
    durationS: D,
    parameters: [
      { label: 'Site altitude', value: `${hotAlt.toFixed(0)} m` },
      { label: 'Ambient temperature', value: `${hotTemp} °C` },
      { label: 'Density ratio', value: `${(hotSigma * 100).toFixed(0)}% of sea-level standard` },
      { label: isFW ? 'Static thrust-to-weight at site' : 'Thrust-to-weight at site', value: `${hotTwr.toFixed(2)} ×` },
      { label: 'Estimated winding temperature', value: `${(hotTemp + d.windingRiseC).toFixed(0)} °C (limit ${limit} °C)` },
    ],
    passCriteria: [
      isFW ? 'Static thrust-to-weight at site ≥ 0.22' : 'Thrust-to-weight at site ≥ 1.4 (1.1 for a controlled hover)',
      `Winding temperature stays ≤ ${limit} °C`,
      'Mission completes without abort; altitude tracks the twin within ±2 m',
    ],
    stimulus: { label: 'Available thrust vs sea-level rating', unit: '%', points: hotPts },
    sim: hotSim,
  });

  // 8. Cooling fault (thermal derate).
  const coolingDuration = 240;
  const coolingStart = coolingDuration * 0.25;
  const coolingAmbient = clamp(product.ambientTempC + 10, -20, 55);
  const coolingSim: SimSettings = {
    ...base,
    durationS: coolingDuration,
    ambientC: coolingAmbient,
    windSteadyMs: Math.min(base.windSteadyMs, 4),
    fault: { type: 'thermal-derate', motorIndex: 0, startS: coolingStart, magnitude: 0.6 },
  };
  const coolingPts: { t: number; value: number }[] = [];
  for (let t = 0; t <= coolingDuration; t += 4) coolingPts.push({ t, value: t >= coolingStart ? 220 : 100 });
  tests.push({
    id: 'cooling-fault',
    name: 'Cooling fault (thermal derate)',
    category: 'fault',
    flyable: true,
    severity: 'extreme',
    objective: 'Motor cooling degrades (blocked inlet or failed fan) in warm air. The thermal monitor must catch the winding limit, abort and land before the winding overheats further.',
    durationS: coolingDuration,
    parameters: [
      { label: 'Fault', value: `Motor 1 thermal resistance ×2.2 at t = ${coolingStart.toFixed(0)} s` },
      { label: 'Ambient', value: `${coolingAmbient.toFixed(0)} °C` },
      { label: 'Winding limit', value: `${limit} °C` },
      { label: 'Estimated steady winding temperature', value: `${(coolingAmbient + d.windingRiseC * (product.airframe === 'vtol' ? 1 : 2.2)).toFixed(0)} °C` },
      { label: 'Test length', value: `${coolingDuration} s (about 3 thermal time constants)` },
    ],
    passCriteria: [
      `If winding temperature crosses ${limit} °C: over-temp detected and abort started`,
      `Peak winding temperature ≤ ${limit + 8} °C`,
      'Controlled descent and touchdown, or mission completes with no over-temperature',
    ],
    stimulus: { label: 'Motor heat rejection capability', unit: '%', points: coolingPts },
    sim: coolingSim,
  });

  return tests;
}

export function scenarioCategoryLabel(category: TestScenario['category']): string {
  return CATEGORY_LABELS[category];
}

export function scenarioSeverityLabel(severity: TestScenario['severity']): string {
  return SEVERITY_LABELS[severity];
}

/** Largest altitude the nominal mission reaches, rounded for display. */
export function scenarioCruiseAltitudeM(product: ProductInput): number {
  return Math.round(cruiseAltitude(product));
}

/** Ground-contact check used by the twin runner (kept here for the report). */
export function missionLandsAtS(product: ProductInput, durationS: number): number {
  let t = 0;
  while (t < durationS + 3 && altitudeCommand(t, durationS, product) > 0.05) t += 0.1;
  return t;
}

export function buildSensorLayout(product: ProductInput, d: Derived): SensorLayout {
  const n = d.motorCount;
  const isFW = product.airframe === 'fixed-wing';
  const cell = selectLoadCell(product.maxThrustPerMotorN);
  const channels: SensorChannel[] = [];
  const peak = d.peakCurrentPerMotorA;
  const packPeak = d.packPeakCurrentA;
  const largeRig = cell.capacityKg > 20;

  channels.push({
    id: 'thrust',
    quantity: 'Thrust (single motor)',
    part: `${cell.capacityKg} kg S-beam load cell (${largeRig ? 'alloy steel' : 'aluminium'}), ±0.03% FS`,
    range: `0–${(cell.capacityKg * 9.80665).toFixed(0)} N`,
    rateHz: 80,
    qty: 1,
    placement: 'In line between the motor mount plate and the stand crosshead, on the thrust axis',
    purpose: 'Static thrust curve, thrust-to-throttle benchmark and the thrust-residual reference for fault detection',
    unitCostUsd: cell.costUsd,
  });
  channels.push({
    id: 'adc',
    quantity: 'Load-cell amplifier',
    part: 'HX711 24-bit bridge amplifier breakout (ADS1232 for >80 SPS)',
    range: '±20 mV/V bridge input',
    rateHz: 80,
    qty: 1,
    placement: 'Beside the load cell, short twisted shielded leads',
    purpose: 'Bridge excitation, low-noise amplification and digitising of the load-cell signal',
    unitCostUsd: 8,
  });
  channels.push({
    id: 'temp',
    quantity: 'Temperature',
    part: 'K-type thermocouple probe + MAX31855 breakout',
    range: product.propulsion === 'gas' ? '-50 to +600 °C' : '-50 to +400 °C',
    rateHz: 4,
    qty: n + 3,
    placement: `${n} motor winding or case, 1 ESC/power board, 1 pack or fuel fitting, 1 ambient inlet`,
    purpose: 'Thermal soak test, continuous temperature limit and over-temp abort rule',
    unitCostUsd: 12,
  });
  channels.push({
    id: 'current',
    quantity: 'Motor current',
    part: peak > 20 ? `Hall current sensor (ACS758, ±${peak > 50 ? 100 : 50} A)` : 'INA226 current/voltage monitor (±20 A shunt)',
    range: `0–${peak > 20 ? (peak > 50 ? 100 : 50) : 20} A`,
    rateHz: 50,
    qty: n,
    placement: 'ESC positive supply lead of each motor',
    purpose: 'Per-motor current residual for partial thrust-loss detection and efficiency check',
    unitCostUsd: peak > 20 ? 14 : 9,
  });
  channels.push({
    id: 'pack',
    quantity: 'Pack current and voltage',
    part: 'Hall pack current sensor + resistor divider (ACS758 + 100 kΩ / 10 kΩ)',
    range: `0–${Math.max(50, Math.ceil((packPeak * 1.5) / 50) * 50)} A, 0–60 V`,
    rateHz: 50,
    qty: 1,
    placement: 'Main battery or fuel-cell lead at the power distribution board',
    purpose: 'State-of-charge estimate, cell-sag check and the low-battery abort rule',
    unitCostUsd: 18,
  });
  channels.push({
    id: 'rpm',
    quantity: 'Motor speed',
    part: 'Optical or Hall tachometer module (IR slot sensor)',
    range: '0–30,000 RPM',
    rateHz: 100,
    qty: n,
    placement: 'Fixed to the stand, looking at a reflective strip on the prop hub or motor bell',
    purpose: 'Independent motor-out detection and thrust-vs-RPM² coefficient check',
    unitCostUsd: 6,
  });
  channels.push({
    id: 'imu',
    quantity: 'Attitude and vibration',
    part: '9-axis IMU module (ICM-42688-P or BNO085)',
    range: '±16 g, ±2000 °/s',
    rateHz: 200,
    qty: 1,
    placement: 'Stand base aligned to the thrust axis; a second unit on the airframe for flight tests',
    purpose: 'Tilt monitoring, ablation of vibration limits and the excessive-tilt abort rule',
    unitCostUsd: 18,
  });
  channels.push({
    id: 'baro',
    quantity: 'Altitude',
    part: 'BMP390 barometric pressure sensor',
    range: '300–1100 hPa',
    rateHz: 25,
    qty: 1,
    placement: 'Stand base, shielded from prop wash',
    purpose: 'Altitude reference for the flight twin and the abort landing profile',
    unitCostUsd: 10,
  });
  if (!isFW) {
    channels.push({
      id: 'airspeed',
      quantity: 'Airspeed',
      part: 'MS4525DO differential pressure sensor + pitot-static probe',
      range: '±1 psi (≈ ±70 m/s)',
      rateHz: 50,
      qty: 1,
      placement: 'Wing leading edge or nose boom, clear of propeller slipstream',
      purpose: 'Wing-borne airspeed for VTOL and forward-flight phases, stall-margin check',
      unitCostUsd: 28,
    });
  }
  if (product.airframe === 'vtol') {
    channels.push({
      id: 'tilt',
      quantity: 'Tilt angle',
      part: 'Magnetic encoder or potentiometer on the tilt-nacelle pivot',
      range: '0–120°',
      rateHz: 50,
      qty: 1,
      placement: 'On the lift-nacelle hinge axis',
      purpose: 'Hover-to-cruise transition timing and tilt-limit monitoring',
      unitCostUsd: 16,
    });
  }
  channels.push({
    id: 'daq',
    quantity: 'Data acquisition and logging',
    part: 'Teensy 4.1 (or ESP32-S3) + microSD logger + shielded wiring and connectors',
    range: '16+ analog/digital channels',
    rateHz: 200,
    qty: 1,
    placement: 'Vibration-isolated enclosure on the stand base, USB or Wi-Fi telemetry link to the suite',
    purpose: 'Synchronised timestamped sampling and CSV export for the digital-twin overlay',
    unitCostUsd: 45,
  });
  channels.push({
    id: 'calibration',
    quantity: 'Calibration and mounting hardware',
    part: 'Calibration masses (2 × 1 kg, 2 × 0.2 kg) + motor mount plate and fasteners',
    range: '0–20 kg calibration',
    rateHz: 0,
    qty: 1,
    placement: 'Load-cell calibration jig; mount plate matched to the motor bolt pattern',
    purpose: 'Two-point load-cell calibration (zero + known mass) before every test campaign',
    unitCostUsd: 28,
  });
  channels.push({
    id: 'stand',
    quantity: `Test stand structure (${cell.capacityKg} kg class)`,
    part: largeRig
      ? 'Heavy aluminium extrusion frame, steel motor plate, polycarbonate blast shield, anchor tether'
      : 'Aluminium extrusion frame, motor plate, polycarbonate prop guard, anchor tether',
    range: `Rated ≥ ${(cell.capacityKg * 9.80665 * 1.5).toFixed(0)} N with shield`,
    rateHz: 0,
    qty: 1,
    placement: 'Benchtop or floor-mounted, thrust axis horizontal, guard around the propeller disc',
    purpose: 'Reaction structure and operator protection for full-throttle and motor-out tests',
    unitCostUsd: largeRig ? 260 : cell.capacityKg > 10 ? 160 : 95,
  });

  const totalChannels = channels.reduce((a, c) => a + c.qty, 0);
  const aggregateRateHz = channels.reduce((a, c) => a + c.qty * c.rateHz, 0);
  const hardwareCostUsd = channels.reduce((a, c) => a + c.qty * c.unitCostUsd, 0);
  const contingencyUsd = hardwareCostUsd * 0.12;
  const softwareCostUsd = 0;
  const totalUsd = hardwareCostUsd + contingencyUsd + softwareCostUsd;

  return {
    loadCell: { capacityKg: cell.capacityKg, requiredN: cell.requiredN, safetyFactor: cell.safetyFactor, style: largeRig ? 'S-beam, alloy steel' : 'S-beam, aluminium' },
    channels,
    totalChannels,
    aggregateRateHz,
    softwareCostUsd,
    hardwareCostUsd,
    contingencyUsd,
    totalUsd,
    mounting: [
      'Bolt the load cell between the motor plate and the fixed crosshead so thrust passes through its primary axis only. Use spherical rod ends or a flexure to remove side load and torque.',
      'Keep the propeller disc at least one diameter clear of the stand and the operator. Fit the polycarbonate guard and anchor tether before the first spin-up.',
      'Bond motor thermocouples to the winding or stator case with high-temperature tape or epoxy; route all sensor leads away from the propeller disc.',
      'Run a two-point calibration with the motor off: zero the amplifier unloaded, hang a known mass (F = m × 9.80665), and store the scale factor in the logger.',
      `Set the load-cell range so the peak rated thrust (${product.maxThrustPerMotorN.toFixed(1)} N) is at or below 67% of full scale. The selected ${cell.capacityKg} kg cell gives ${(cell.capacityKg * 9.80665).toFixed(0)} N full scale.`,
    ],
    notes: [
      'Sample the load cell at 80 SPS with the HX711. For step or motor-out transients above 2 Hz, replace it with an ADS1232 or ADS1256 board and raise the DAQ rate.',
      'Per-motor current and RPM channels are what make partial thrust loss (for example a chipped propeller) visible before total thrust changes much.',
      'Estimates use typical low-volume supplier prices in USD. Check current prices and add shipping, import duty and spares when placing orders.',
      'Join all signal grounds at the DAQ star point and keep motor-phase wires away from thermocouple and load-cell leads to avoid switching noise.',
    ],
    softwareNotes: [
      'Phase 1 software: $0. The suite is a static web app that runs in the browser with no server or database.',
      'Hosting: local use is free; a static host free tier (Cloudflare Pages, Netlify or GitHub Pages) is $0 for this size of app. A custom domain is about $12 per year and is optional.',
      'If a shared team dashboard with saved runs is needed later, a small managed host is about $0–7 per month on a free or starter plan.',
    ],
  };
}

/** Re-derive the thermal limit and site thrust for quick UI readouts. */
export function quickSiteSummary(product: ProductInput): { twrSite: number; limit: number } {
  const d = deriveRequirements(product);
  return { twrSite: d.twrSite, limit: d.thermalLimitC };
}

/** Electric power for one rotor at a given thrust and density; exported for the bench report. */
export function benchPrediction(product: ProductInput, d: Derived, throttlePct: number): { thrustN: number; currentA: number } {
  const rho = airDensity(product.altitudeM, product.ambientTempC);
  const thrustN = (product.maxThrustPerMotorN * (rho / 1.225) * clamp(throttlePct, 0, 100)) / 100;
  const powerW = rotorElectricPowerW(thrustN, rho, d.diskAreaM2, product.propulsion);
  return { thrustN, currentA: powerW / d.simNominalV };
}
