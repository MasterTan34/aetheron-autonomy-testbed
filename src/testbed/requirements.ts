// Product presets and the requirement derivation engine. Every test parameter
// in the suite comes from these derived numbers (thrust class, power, density,
// thermal rise, control margin), so a new product design re-derives the rig.
import {
  CL_MAX,
  ESC_EFF,
  FM,
  G,
  LD_RATIO,
  MOTOR_EFF,
  MOTOR_RTH_KW,
  PACK_C_RATING,
  PROP_EFF,
  RHO0,
  USABLE_FRACTION,
  clamp,
  thermalLimitFor,
  worstStatus,
  type Derived,
  type ProductInput,
  type RequirementCheck,
  type Status,
} from './types';

export interface Preset {
  id: string;
  label: string;
  description: string;
  product: ProductInput;
}

export const PRESETS: Preset[] = [
  {
    id: 'survey-quad',
    label: 'Survey quad',
    description: '2.5 kg electric quadcopter, 12 in props, 6S pack, hover survey.',
    product: {
      name: 'Survey Quad Q4',
      airframe: 'multirotor',
      propulsion: 'electric',
      motorCount: 4,
      mtowKg: 2.5,
      payloadKg: 0.5,
      maxThrustPerMotorN: 18,
      propDiameterIn: 12,
      wingAreaM2: 0,
      batteryCells: 6,
      batteryMah: 6000,
      cruiseSpeedMs: 12,
      enduranceMin: 18,
      maxWindMs: 10,
      ambientTempC: 25,
      altitudeM: 0,
      mission: 'hover-survey',
    },
  },
  {
    id: 'cargo-hexa',
    label: 'Cargo hexacopter',
    description: '12 kg electric hexacopter, 17 in props, 12S pack, cargo delivery.',
    product: {
      name: 'Cargo Hexa H6',
      airframe: 'multirotor',
      propulsion: 'electric',
      motorCount: 6,
      mtowKg: 12,
      payloadKg: 3,
      maxThrustPerMotorN: 65,
      propDiameterIn: 17,
      wingAreaM2: 0,
      batteryCells: 12,
      batteryMah: 22000,
      cruiseSpeedMs: 15,
      enduranceMin: 25,
      maxWindMs: 12,
      ambientTempC: 30,
      altitudeM: 500,
      mission: 'cargo-delivery',
    },
  },
  {
    id: 'patrol-fw',
    label: 'Patrol fixed-wing',
    description: '8 kg electric fixed-wing, 16 in prop, 6S pack, perimeter patrol.',
    product: {
      name: 'Patrol Fixed-Wing P1',
      airframe: 'fixed-wing',
      propulsion: 'electric',
      motorCount: 1,
      mtowKg: 8,
      payloadKg: 1.2,
      maxThrustPerMotorN: 28,
      propDiameterIn: 16,
      wingAreaM2: 0.65,
      batteryCells: 6,
      batteryMah: 12000,
      cruiseSpeedMs: 22,
      enduranceMin: 45,
      maxWindMs: 12,
      ambientTempC: 20,
      altitudeM: 300,
      mission: 'perimeter-patrol',
    },
  },
  {
    id: 'vtol-hybrid',
    label: 'Hybrid VTOL',
    description: '9 kg hybrid-electric VTOL, 4 lift motors, 12S buffer pack, long endurance.',
    product: {
      name: 'VTOL Long-Range V4',
      airframe: 'vtol',
      propulsion: 'hybrid',
      motorCount: 4,
      mtowKg: 9,
      payloadKg: 1.5,
      maxThrustPerMotorN: 60,
      propDiameterIn: 16,
      wingAreaM2: 0.55,
      batteryCells: 12,
      batteryMah: 12000,
      cruiseSpeedMs: 20,
      enduranceMin: 45,
      maxWindMs: 11,
      ambientTempC: 22,
      altitudeM: 200,
      mission: 'long-endurance',
    },
  },
];

/** ISA troposphere density with a local temperature offset from 15 C. */
export function airDensity(altitudeM: number, ambientC: number): number {
  const tIsa = 288.15 - 0.0065 * altitudeM;
  const pressure = 101325 * Math.pow(tIsa / 288.15, 5.2559);
  const temperature = tIsa + (ambientC - 15);
  return pressure / (287.05 * temperature);
}

/** Ideal induced power for one rotor: T^1.5 / sqrt(2 rho A). */
export function inducedPowerW(thrustN: number, rho: number, diskAreaM2: number): number {
  if (thrustN <= 0 || diskAreaM2 <= 0) return 0;
  return Math.pow(thrustN, 1.5) / Math.sqrt(2 * rho * diskAreaM2);
}

/** Electrical input power for one rotor at a given thrust. */
export function rotorElectricPowerW(thrustN: number, rho: number, diskAreaM2: number, propulsion: PropulsionInput): number {
  const ideal = inducedPowerW(thrustN, rho, diskAreaM2);
  return ideal / FM[propulsion] / (MOTOR_EFF * ESC_EFF);
}

type PropulsionInput = ProductInput['propulsion'];

/** Tilt angle needed to hover against a steady wind (drag-area estimate). */
export function windTiltDeg(weightN: number, dragAreaM2: number, windMs: number, rho: number): number {
  const force = 0.5 * rho * dragAreaM2 * windMs * windMs;
  return (Math.atan2(force, weightN) * 180) / Math.PI;
}

function checkStatus(value: number, ok: number, warn: number, lowerIsBetter: boolean): Status {
  if (lowerIsBetter) {
    if (value <= ok) return 'ok';
    if (value <= warn) return 'warn';
    return 'fail';
  }
  if (value >= ok) return 'ok';
  if (value >= warn) return 'warn';
  return 'fail';
}

export function deriveRequirements(p: ProductInput): Derived {
  const n = Math.max(1, Math.round(p.motorCount));
  const weightN = p.mtowKg * G;
  const rho = airDensity(p.altitudeM, p.ambientTempC);
  const densityRatio = rho / RHO0;
  const diskArea = Math.PI * Math.pow((p.propDiameterIn * 0.0254) / 2, 2);
  const diskLoadingNm2 = p.airframe === 'fixed-wing' || diskArea <= 0 ? 0 : weightN / (diskArea * n);
  const isFW = p.airframe === 'fixed-wing';
  const thermalLimitC = thermalLimitFor(p.propulsion);

  const maxTotalRated = p.maxThrustPerMotorN * n;
  const maxThrustSite = p.maxThrustPerMotorN * densityRatio;
  const maxTotalSite = maxThrustSite * n;
  const twrRated = maxTotalRated / weightN;
  const twrSite = maxTotalSite / weightN;

  // Hover/cruise thrust and power per motor.
  const hoverThrustPerMotorN = isFW ? 0 : weightN / n;
  const cruiseThrustTotalN = isFW ? weightN / LD_RATIO : 0;
  const hoverPowerPerMotorW = isFW
    ? 0
    : rotorElectricPowerW(hoverThrustPerMotorN, rho, diskArea, p.propulsion);
  const totalHoverPowerW = hoverPowerPerMotorW * n;
  const cruiseDragN = weightN / LD_RATIO;
  const cruisePowerW =
    isFW || p.airframe === 'vtol'
      ? (cruiseDragN * p.cruiseSpeedMs) / PROP_EFF / (MOTOR_EFF * ESC_EFF)
      : 0;
  // Endurance power: wing-borne cruise for fixed-wing and VTOL, hover for multirotor.
  const endurancePowerW = isFW || p.airframe === 'vtol' ? cruisePowerW : totalHoverPowerW;

  // Pack and energy.
  const voltageNominalV = p.batteryCells > 0 ? p.batteryCells * 3.7 : 0;
  let usableEnergyWh = voltageNominalV * (p.batteryMah / 1000) * USABLE_FRACTION;
  const energyAutoSized = usableEnergyWh <= 0;
  if (energyAutoSized) {
    // Gas or fuel-based designs: fuel is sized to the target endurance.
    usableEnergyWh = (p.enduranceMin / 60) * endurancePowerW * 1.15;
  }
  const packEnergyWh = usableEnergyWh / USABLE_FRACTION;
  const simCells = p.batteryCells > 0 ? p.batteryCells : 13;
  const simCapacityMah = p.batteryMah > 0 ? p.batteryMah : (packEnergyWh * 1000) / (simCells * 3.7);
  const simNominalV = simCells * 3.7;

  const peakPowerPerMotorW = rotorElectricPowerW(p.maxThrustPerMotorN, RHO0, diskArea, p.propulsion);
  const hoverRefPower = isFW ? cruisePowerW / n : hoverPowerPerMotorW;
  const hoverCurrentPerMotorA = hoverRefPower / simNominalV;
  const peakCurrentPerMotorA = peakPowerPerMotorW / simNominalV;
  const packPeakCurrentA = isFW ? peakCurrentPerMotorA : peakCurrentPerMotorA * n;
  const packMaxCurrentA = (simCapacityMah / 1000) * PACK_C_RATING;

  const estimatedEnduranceMin = (usableEnergyWh / Math.max(endurancePowerW, 1)) * 60;
  const estimatedHoverEnduranceMin = (usableEnergyWh / Math.max(totalHoverPowerW, 1)) * 60;

  // Steady winding temperature estimate (first-order thermal resistance).
  const heatRefPower = (p.airframe === 'vtol' ? totalHoverPowerW : endurancePowerW) / n;
  const heatPerMotorW = heatRefPower * (1 - MOTOR_EFF);
  const windingRiseC = heatPerMotorW * MOTOR_RTH_KW;
  const estimatedWindingTempC = p.ambientTempC + windingRiseC;

  // Wind disturbance estimate.
  const dragAreaM2 = 0.07 * Math.pow(p.mtowKg, 0.67);
  const dragAtMaxWindN = 0.5 * rho * dragAreaM2 * p.maxWindMs * p.maxWindMs;
  const tiltAtMaxWindDeg = windTiltDeg(weightN, dragAreaM2, p.maxWindMs, rho);

  // Wing loading.
  const wingLoadingNm2 = p.wingAreaM2 > 0 ? weightN / p.wingAreaM2 : 0;
  const stallSpeedMs =
    p.wingAreaM2 > 0 ? Math.sqrt((2 * weightN) / (rho * p.wingAreaM2 * CL_MAX)) : 0;
  const cruiseToStall = stallSpeedMs > 0 ? p.cruiseSpeedMs / stallSpeedMs : 0;

  const checks: RequirementCheck[] = [];

  if (isFW) {
    const s = checkStatus(twrRated, 0.3, 0.22, false);
    checks.push({
      id: 'twr',
      label: 'Static thrust-to-weight',
      value: `${twrRated.toFixed(2)} ×`,
      limit: '≥ 0.30 (≥ 0.22 watch)',
      status: s,
      note: 'Fixed-wing needs enough static thrust for take-off and climb-out.',
    });
  } else {
    const s = checkStatus(twrSite, 2.0, 1.6, false);
    checks.push({
      id: 'twr',
      label: 'Thrust-to-weight at site',
      value: `${twrSite.toFixed(2)} ×`,
      limit: '≥ 2.0 (≥ 1.6 watch)',
      status: s,
      note: 'Below 1.6 the vehicle cannot recover from a gust or a partial motor loss.',
    });
  }

  const enduranceStatus = checkStatus(estimatedEnduranceMin / Math.max(p.enduranceMin, 0.1), 1.0, 0.85, false);
  checks.push({
    id: 'endurance',
    label: 'Estimated endurance vs target',
    value: `${estimatedEnduranceMin.toFixed(0)} / ${p.enduranceMin.toFixed(0)} min`,
    limit: '≥ 100% of target',
    status: enduranceStatus,
    note: energyAutoSized
      ? 'Fuel is auto-sized to the target for gas designs. Estimate uses cruise power.'
      : 'Uses 80% usable pack energy and the derived hover or cruise power.',
  });

  const cRating = packPeakCurrentA / Math.max(simCapacityMah / 1000, 0.01);
  const currentStatus = checkStatus(cRating, PACK_C_RATING, PACK_C_RATING * 1.25, true);
  checks.push({
    id: 'current',
    label: 'Peak pack current',
    value: `${packPeakCurrentA.toFixed(0)} A (${cRating.toFixed(1)}C)`,
    limit: `≤ ${PACK_C_RATING}C pack rating`,
    status: currentStatus,
    note: 'Full-throttle static current for all motors at sea-level standard day.',
  });

  if (!isFW) {
    const dlStatus = checkStatus(diskLoadingNm2, 130, 190, true);
    checks.push({
      id: 'disk',
      label: 'Disk loading',
      value: `${diskLoadingNm2.toFixed(0)} N/m²`,
      limit: '≤ 130 (≤ 190 watch)',
      status: dlStatus,
      note: 'Low disk loading gives longer hover endurance and a cooler motor.',
    });
  }

  const tempMargin = thermalLimitC - estimatedWindingTempC;
  const tempStatus: Status = tempMargin >= 15 ? 'ok' : tempMargin >= 0 ? 'warn' : 'fail';
  checks.push({
    id: 'thermal',
    label: 'Estimated winding temperature',
    value: `${estimatedWindingTempC.toFixed(0)} °C (limit ${thermalLimitC} °C)`,
    limit: `Margin ≥ 15 °C`,
    status: tempStatus,
    note: 'Steady hover or cruise heat through a 1.4 K/W motor thermal resistance.',
  });

  const windStatus = checkStatus(tiltAtMaxWindDeg, 20, 28, true);
  checks.push({
    id: 'wind',
    label: 'Tilt in maximum wind',
    value: `${tiltAtMaxWindDeg.toFixed(0)}° at ${p.maxWindMs} m/s`,
    limit: '≤ 20° (≤ 28° watch)',
    status: windStatus,
    note: 'Hover tilt needed to hold position against the rated wind.',
  });

  const payloadStatus = checkStatus(p.payloadKg / Math.max(p.mtowKg, 0.01), 0.45, 0.55, true);
  checks.push({
    id: 'payload',
    label: 'Payload fraction',
    value: `${((p.payloadKg / Math.max(p.mtowKg, 0.01)) * 100).toFixed(0)}%`,
    limit: '≤ 45% (≤ 55% watch)',
    status: payloadStatus,
    note: 'Payload above 55% of MTOW leaves little thrust margin for transients.',
  });

  if (p.wingAreaM2 > 0) {
    const stallStatus = checkStatus(cruiseToStall, 1.3, 1.15, false);
    checks.push({
      id: 'stall',
      label: 'Cruise speed vs stall',
      value: `${p.cruiseSpeedMs.toFixed(0)} / ${stallSpeedMs.toFixed(0)} m/s (${cruiseToStall.toFixed(2)}×)`,
      limit: '≥ 1.30× stall (≥ 1.15× watch)',
      status: stallStatus,
      note: 'Wing-borne phase margin above the clean stall speed at 1.2 CL max.',
    });
  }

  const overall = worstStatus(checks.map((c) => c.status));

  return {
    airframe: p.airframe,
    propulsion: p.propulsion,
    motorCount: n,
    weightN,
    payloadFraction: p.payloadKg / Math.max(p.mtowKg, 0.01),
    hoverThrustPerMotorN,
    cruiseThrustTotalN,
    maxThrustPerMotorSiteN: maxThrustSite,
    maxTotalThrustRatedN: maxTotalRated,
    maxTotalThrustSiteN: maxTotalSite,
    twrRated,
    twrSite,
    diskAreaM2: diskArea,
    diskLoadingNm2,
    rho,
    densityRatio,
    voltageNominalV,
    packEnergyWh,
    usableEnergyWh,
    energyAutoSized,
    hoverPowerPerMotorW,
    totalHoverPowerW,
    cruisePowerW,
    endurancePowerW,
    hoverCurrentPerMotorA,
    peakCurrentPerMotorA,
    packPeakCurrentA,
    packMaxCurrentA,
    estimatedEnduranceMin,
    estimatedHoverEnduranceMin,
    heatPerMotorW,
    windingRiseC,
    estimatedWindingTempC,
    thermalLimitC,
    dragAreaM2,
    dragAtMaxWindN,
    tiltAtMaxWindDeg,
    wingLoadingNm2,
    stallSpeedMs,
    cruiseToStall,
    simCells,
    simCapacityMah,
    simNominalV,
    checks,
    overall,
  };
}

export function clampProductNumber(p: ProductInput): ProductInput {
  return {
    ...p,
    motorCount: clamp(Math.round(p.motorCount), 1, 12),
    mtowKg: clamp(p.mtowKg, 0.2, 2000),
    payloadKg: clamp(p.payloadKg, 0, p.mtowKg),
    maxThrustPerMotorN: clamp(p.maxThrustPerMotorN, 0.5, 5000),
    propDiameterIn: clamp(p.propDiameterIn, 3, 80),
    wingAreaM2: clamp(p.wingAreaM2, 0, 60),
    batteryCells: clamp(Math.round(p.batteryCells), 0, 24),
    batteryMah: clamp(p.batteryMah, 0, 100000),
    cruiseSpeedMs: clamp(p.cruiseSpeedMs, 1, 120),
    enduranceMin: clamp(p.enduranceMin, 1, 600),
    maxWindMs: clamp(p.maxWindMs, 0, 40),
    ambientTempC: clamp(p.ambientTempC, -40, 60),
    altitudeM: clamp(p.altitudeM, 0, 6000),
  };
}
