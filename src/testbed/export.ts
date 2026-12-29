// Markdown R&D report for the adaptive test-environment and autonomy suite.
import {
  AIRFRAME_LABELS,
  CATEGORY_LABELS,
  FAULT_LABELS,
  MISSION_LABELS,
  PROPULSION_LABELS,
  SEVERITY_LABELS,
  STATE_LABELS,
  thermalLimitFor,
  type Derived,
  type ProductInput,
  type SensorLayout,
  type SimResult,
  type SimSettings,
  type TestScenario,
} from './types';
import { benchPrediction } from './scenarios';

const n = (value: number | null | undefined, digits = 2): string =>
  value === null || value === undefined || !Number.isFinite(value) ? '—' : value.toFixed(digits);

const statusText: Record<string, string> = { ok: 'PASS', warn: 'WATCH', fail: 'FAIL', na: 'N/A' };

export interface BenchEntry {
  peakThrustN: number | null;
  peakCurrentA: number | null;
  steadyTempC: number | null;
}

export interface TwinReport {
  scenarioName: string;
  settings: SimSettings;
  result: { live: SimResult; baseline: SimResult };
}

export interface ReportInput {
  product: ProductInput;
  derived: Derived;
  tests: TestScenario[];
  layout: SensorLayout;
  twin: TwinReport | null;
  bench: BenchEntry;
}

function yesNo(value: boolean | null): string {
  if (value === null) return '—';
  return value ? 'yes' : 'no';
}

export function buildReport(input: ReportInput): string {
  const { product: p, derived: d, tests, layout, twin, bench } = input;
  const lines: string[] = [];
  const stamp = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';

  lines.push('# Aetheron Engineering — Adaptive Test Environment & UAV Autonomy Report');
  lines.push('');
  lines.push(`Generated: ${stamp}`);
  lines.push(`Product: ${p.name} (${AIRFRAME_LABELS[p.airframe]}, ${PROPULSION_LABELS[p.propulsion]}, ${d.motorCount} motor${d.motorCount === 1 ? '' : 's'})`);
  lines.push('');

  lines.push('## 1. Product inputs');
  lines.push('');
  lines.push('| Parameter | Value | Unit |');
  lines.push('| --- | --- | --- |');
  lines.push(`| Airframe class | ${AIRFRAME_LABELS[p.airframe]} | — |`);
  lines.push(`| Propulsion type | ${PROPULSION_LABELS[p.propulsion]} | — |`);
  lines.push(`| Motors / propulsors | ${d.motorCount} | count |`);
  lines.push(`| Maximum take-off mass | ${n(p.mtowKg, 2)} | kg |`);
  lines.push(`| Payload mass | ${n(p.payloadKg, 2)} | kg |`);
  lines.push(`| Max static thrust per motor | ${n(p.maxThrustPerMotorN, 1)} | N |`);
  lines.push(`| Propeller diameter | ${n(p.propDiameterIn, 1)} | in |`);
  if (p.wingAreaM2 > 0) lines.push(`| Wing area | ${n(p.wingAreaM2, 2)} | m² |`);
  lines.push(`| Battery | ${p.batteryCells > 0 ? `${p.batteryCells}S ${n(p.batteryMah, 0)} mAh` : 'fuel / auto-sized energy buffer'} | — |`);
  lines.push(`| Cruise speed | ${n(p.cruiseSpeedMs, 1)} | m/s |`);
  lines.push(`| Target endurance | ${n(p.enduranceMin, 0)} | min |`);
  lines.push(`| Rated maximum wind | ${n(p.maxWindMs, 1)} | m/s |`);
  lines.push(`| Site ambient temperature | ${n(p.ambientTempC, 0)} | °C |`);
  lines.push(`| Site altitude | ${n(p.altitudeM, 0)} | m |`);
  lines.push(`| Mission profile | ${MISSION_LABELS[p.mission]} | — |`);
  lines.push('');

  lines.push('## 2. Derived requirements');
  lines.push('');
  lines.push('| Parameter | Value | Unit |');
  lines.push('| --- | --- | --- |');
  lines.push(`| Weight | ${n(d.weightN, 1)} | N |`);
  lines.push(`| Hover thrust per motor | ${d.hoverThrustPerMotorN > 0 ? n(d.hoverThrustPerMotorN, 2) : '—'} | N |`);
  lines.push(`| Thrust-to-weight (rated / at site) | ${n(d.twrRated, 2)} / ${n(d.twrSite, 2)} | × |`);
  lines.push(`| Rotor disc area (each) | ${n(d.diskAreaM2, 4)} | m² |`);
  lines.push(`| Disk loading | ${d.diskLoadingNm2 > 0 ? n(d.diskLoadingNm2, 0) : '—'} | N/m² |`);
  lines.push(`| Air density at site | ${n(d.rho, 3)} | kg/m³ |`);
  lines.push(`| Density ratio | ${n(d.densityRatio, 3)} | — |`);
  lines.push(`| Hover power per motor | ${d.hoverPowerPerMotorW > 0 ? n(d.hoverPowerPerMotorW, 0) : '—'} | W |`);
  lines.push(`| Cruise power | ${d.cruisePowerW > 0 ? n(d.cruisePowerW, 0) : '—'} | W |`);
  lines.push(`| Peak current per motor | ${n(d.peakCurrentPerMotorA, 1)} | A |`);
  lines.push(`| Peak pack current | ${n(d.packPeakCurrentA, 0)} | A |`);
  lines.push(`| Usable pack energy | ${n(d.usableEnergyWh, 1)} | Wh |`);
  lines.push(`| Estimated endurance | ${n(d.estimatedEnduranceMin, 1)} | min |`);
  lines.push(`| Estimated winding temperature | ${n(d.estimatedWindingTempC, 0)} | °C |`);
  lines.push(`| Winding temperature limit | ${thermalLimitFor(p.propulsion)} | °C |`);
  lines.push(`| Tilt in rated wind | ${n(d.tiltAtMaxWindDeg, 0)} | ° |`);
  lines.push(`| Overall requirement status | ${statusText[d.overall]} | — |`);
  lines.push('');
  lines.push('| Check | Value | Limit | Status | Note |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const c of d.checks) {
    lines.push(`| ${c.label} | ${c.value} | ${c.limit} | ${statusText[c.status]} | ${c.note} |`);
  }
  lines.push('');

  lines.push('## 3. Generated virtual test matrix');
  lines.push('');
  lines.push('| Test | Category | Severity | Length (s) | Flyable in twin | Objective |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const t of tests) {
    lines.push(`| ${t.name} | ${CATEGORY_LABELS[t.category]} | ${SEVERITY_LABELS[t.severity]} | ${n(t.durationS, 0)} | ${t.flyable ? 'yes' : 'bench only'} | ${t.objective} |`);
  }
  lines.push('');
  for (const t of tests) {
    lines.push(`### ${t.name}`);
    lines.push('');
    for (const param of t.parameters) lines.push(`- ${param.label}: ${param.value}`);
    lines.push('- Pass criteria:');
    for (const c of t.passCriteria) lines.push(`  - ${c}`);
    lines.push('');
  }

  lines.push('## 4. Recommended test-stand sensor layout');
  lines.push('');
  lines.push(`Load cell: ${layout.loadCell.capacityKg} kg ${layout.loadCell.style} (required ${n(layout.loadCell.requiredN, 1)} N at ${n(layout.loadCell.safetyFactor, 1)}× peak thrust; full scale ${n(layout.loadCell.capacityKg * 9.80665, 0)} N).`);
  lines.push('');
  lines.push('| Quantity | Sensor / part | Range | Rate (Hz) | Qty | Placement | Purpose | Est. unit cost (USD) | Est. line cost (USD) |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const c of layout.channels) {
    lines.push(`| ${c.quantity} | ${c.part} | ${c.range} | ${n(c.rateHz, 0)} | ${c.qty} | ${c.placement} | ${c.purpose} | ${n(c.unitCostUsd, 2)} | ${n(c.unitCostUsd * c.qty, 2)} |`);
  }
  lines.push('');
  lines.push(`Total channels: ${layout.totalChannels}. Aggregate sample rate: ${layout.aggregateRateHz} Hz.`);
  lines.push('');
  lines.push('### Mounting and calibration');
  lines.push('');
  for (const m of layout.mounting) lines.push(`- ${m}`);
  lines.push('');
  lines.push('### Rig notes');
  lines.push('');
  for (const note of layout.notes) lines.push(`- ${note}`);
  lines.push('');

  lines.push('## 5. Budget (Phase 2 hardware kit)');
  lines.push('');
  lines.push('| Item | Est. cost (USD) |');
  lines.push('| --- | --- |');
  lines.push(`| Phase 1 software (this suite, browser only) | ${n(layout.softwareCostUsd, 2)} |`);
  lines.push(`| Sensors, DAQ, calibration and stand hardware | ${n(layout.hardwareCostUsd, 2)} |`);
  lines.push(`| Contingency (12%) | ${n(layout.contingencyUsd, 2)} |`);
  lines.push(`| **Total per test rig** | **${n(layout.totalUsd, 2)}** |`);
  lines.push('');
  lines.push('### Software and hosting cost notes');
  lines.push('');
  for (const note of layout.softwareNotes) lines.push(`- ${note}`);
  lines.push('');

  lines.push('## 6. Digital-twin validation run');
  lines.push('');
  if (!twin) {
    lines.push('No digital-twin run has been executed yet. Open the Digital Twin tab, select a scenario and run the mission.');
  } else {
    const s = twin.result.live.summary;
    const st = twin.settings;
    lines.push(`Scenario: **${twin.scenarioName}**`);
    lines.push('');
    lines.push('| Input | Value |');
    lines.push('| --- | --- |');
    lines.push(`| Mission profile | ${MISSION_LABELS[st.mission]} |`);
    lines.push(`| Mission length | ${n(st.durationS, 0)} s |`);
    lines.push(`| Steady wind / gust | ${n(st.windSteadyMs, 1)} m/s / ${n(st.gustPeakMs, 1)} m/s (${st.gustAxis}, shear ${yesNo(st.shear)}) |`);
    lines.push(`| Ambient / site altitude | ${n(st.ambientC, 1)} °C / ${n(st.altitudeM, 0)} m |`);
    lines.push(`| Starting state of charge | ${n(st.initialSocPct, 1)}% |`);
    lines.push(`| Injected fault | ${st.fault ? `${FAULT_LABELS[st.fault.type]} on motor ${st.fault.motorIndex + 1} at t = ${n(st.fault.startS, 1)} s (magnitude ${n(st.fault.magnitude, 2)})` : 'none'} |`);
    lines.push('');
    lines.push('| Result (live) | Value |');
    lines.push('| --- | --- |');
    lines.push(`| Final autonomy state | ${STATE_LABELS[s.finalState]} |`);
    lines.push(`| Fault detected | ${yesNo(s.detected)}${s.detectionTimeS !== null ? ` at t = ${n(s.detectionTimeS, 2)} s` : ''} |`);
    lines.push(`| Reaction time from trigger | ${s.reactionTimeS !== null ? `${n(s.reactionTimeS, 2)} s` : '—'} |`);
    lines.push(`| Recovery / abort | ${s.abortTriggered ? `ABORT at t = ${n(s.abortTimeS, 2)} s` : s.recovered ? `RECOVERY, settled after ${n(s.recoverTimeS, 2)} s` : 'not triggered'} |`);
    lines.push(`| Mission completed without abort | ${yesNo(s.missionCompleted)} |`);
    lines.push(`| Touchdown time | ${s.landingTimeS !== null ? `${n(s.landingTimeS, 2)} s` : '—'} |`);
    lines.push(`| Peak thrust residual | ${n(s.maxResidualPct, 1)}% (per-motor ${n(s.maxMotorResidualPct, 0)}%) |`);
    lines.push(`| Max altitude loss vs digital twin | ${n(s.maxAltitudeLossM, 2)} m |`);
    lines.push(`| Peak tilt | ${n(s.maxTiltDeg, 1)}° |`);
    lines.push(`| Peak winding temperature | ${n(s.maxWindingTempC, 1)} °C |`);
    lines.push(`| Minimum cell voltage | ${n(s.minCellV, 2)} V |`);
    lines.push(`| Minimum state of charge | ${n(s.minSocPct, 1)}% |`);
    lines.push(`| Peak descent rate | ${n(s.maxDescentRateMs, 2)} m/s |`);
    lines.push(`| Energy used | ${n(s.energyUsedWh, 2)} Wh |`);
    lines.push('');
    lines.push('### Event log');
    lines.push('');
    lines.push('| Time (s) | Type | Event |');
    lines.push('| --- | --- | --- |');
    for (const e of twin.result.live.events) {
      lines.push(`| ${n(e.t, 2)} | ${e.kind.toUpperCase()} | ${e.message} |`);
    }
  }
  lines.push('');

  if (twin) {
    lines.push('## 7. Bench validation (static thrust data entry)');
    lines.push('');
    lines.push('| Quantity | Predicted | Measured | Difference |');
    lines.push('| --- | --- | --- | --- |');
    const pred = benchPrediction(p, d, 100);
    const diff = (measured: number | null, predicted: number): string => (measured === null ? '—' : `${(((measured - predicted) / predicted) * 100).toFixed(1)}%`);
    lines.push(`| Peak static thrust at site (N) | ${n(pred.thrustN, 2)} | ${bench.peakThrustN !== null ? n(bench.peakThrustN, 2) : '—'} | ${diff(bench.peakThrustN, pred.thrustN)} |`);
    lines.push(`| Peak current at full throttle (A) | ${n(pred.currentA, 2)} | ${bench.peakCurrentA !== null ? n(bench.peakCurrentA, 2) : '—'} | ${diff(bench.peakCurrentA, pred.currentA)} |`);
    lines.push(`| Steady winding temperature (°C) | ${n(d.estimatedWindingTempC, 1)} (estimate) | ${bench.steadyTempC !== null ? n(bench.steadyTempC, 1) : '—'} | ${bench.steadyTempC !== null ? `${(bench.steadyTempC - d.estimatedWindingTempC).toFixed(1)} °C` : '—'} |`);
    lines.push('');
    if (bench.peakThrustN !== null) {
      lines.push(`Bench verdict: measured peak thrust is ${(((bench.peakThrustN - pred.thrustN) / pred.thrustN) * 100).toFixed(1)}% from the momentum-theory prediction. A difference within ±10% is normal for small propellers; use the measured value to tune the figure of merit in a later revision.`);
      lines.push('');
    }
  }

  lines.push('## 8. Model notes and limits');
  lines.push('');
  lines.push('- Thrust and hover power use actuator-disc momentum theory with a propulsion figure of merit (electric 0.62, hybrid 0.55, gas 0.48), motor efficiency 0.84 and ESC efficiency 0.95. Real propeller data (thrust stands, UIUC database) gives better absolute accuracy.');
  lines.push('- Air density uses the ISA troposphere with the local temperature offset applied. Wind tilt uses a flat-plate drag-area estimate (0.07 × MTOW^0.67).');
  lines.push('- The digital twin is a reduced-order model: vertical point-mass dynamics, first-order tilt lag, first-order motor thermal model (1.4 K/W, 55 J/K) and a generic pack model (3.3 V empty, 0.90 V per cell from state of charge, 3.5 mΩ per cell internal resistance).');
  lines.push('- The autonomy monitor uses these rules: thrust residual above 10% total or 12% per motor for 0.35 s; winding temperature above the insulation limit; state of charge at or below 20%; cell voltage below 3.25 V; tilt above 42°. Motor-out on fewer than six lift motors, or remaining thrust below 1.1 × weight, triggers ABORT (controlled landing); otherwise the monitor reallocates to healthy motors.');
  lines.push('- Fixed-wing and VTOL wing-borne phases use cruise drag (L/D = 12) and cruise power for endurance and heat; the hover phase is momentum-theory based.');
  lines.push('- Cost figures are planning estimates for low-volume prototype hardware and must be confirmed with current supplier quotes. Validate the sensor selection and all limits on a restrained test stand before flight.');
  lines.push('');
  return lines.join('\n');
}

export function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
