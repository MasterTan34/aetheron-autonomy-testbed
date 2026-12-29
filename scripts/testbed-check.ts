// Engine sanity check for the adaptive test-environment and autonomy suite.
// Run with: bun run scripts/testbed-check.ts
import {
  G,
  RHO0,
  type ProductInput,
} from '../src/testbed/types';
import { PRESETS, airDensity, deriveRequirements, inducedPowerW } from '../src/testbed/requirements';
import { buildSensorLayout, buildVirtualTests, selectLoadCell } from '../src/testbed/scenarios';
import { runTwin } from '../src/testbed/sim';

let failures = 0;
const check = (name: string, condition: boolean, detail = ''): void => {
  if (condition) console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  else {
    failures += 1;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
};
const near = (a: number, b: number, tol: number): boolean => Math.abs(a - b) <= tol;
const fmt = (v: number | null | undefined, digits = 2): string => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(digits));

// ---- Physics checks -------------------------------------------------------
check('sea-level standard density', near(airDensity(0, 15), 1.225, 0.002), `${airDensity(0, 15).toFixed(4)} kg/m³`);
check('density drops with altitude', near(airDensity(2000, 15), 1.0066, 0.004), `${airDensity(2000, 15).toFixed(4)} kg/m³`);
check('hot air is less dense', airDensity(0, 40) < airDensity(0, 15));

const survey = PRESETS[0].product;
const ds = deriveRequirements(survey);
const area12 = Math.PI * Math.pow((12 * 0.0254) / 2, 2);
const hoverT = (survey.mtowKg * G) / 4;
const handIdeal = inducedPowerW(hoverT, RHO0, area12);
const handIdealSite = inducedPowerW(hoverT, ds.rho, area12);
const handElec = handIdealSite / 0.62 / (0.84 * 0.95);
check('survey quad hover thrust per motor', near(ds.hoverThrustPerMotorN, hoverT, 1e-6), `${ds.hoverThrustPerMotorN.toFixed(2)} N`);
check('survey quad hover power per motor (hand calc)', near(ds.hoverPowerPerMotorW, handElec, 0.05), `${ds.hoverPowerPerMotorW.toFixed(2)} W vs ${handElec.toFixed(2)} W (ideal SL ${handIdeal.toFixed(2)} W)`);
check('survey quad TWR', near(ds.twrRated, 72 / (2.5 * G), 1e-6), `${ds.twrRated.toFixed(2)}`);
check('survey quad endurance estimate', ds.estimatedEnduranceMin > 20 && ds.estimatedEnduranceMin < 25, `${ds.estimatedEnduranceMin.toFixed(1)} min`);
check('survey quad overall requirements not failing', ds.overall !== 'fail', `overall=${ds.overall}`);

const cargo = PRESETS[1].product;
const dc = deriveRequirements(cargo);
const fw = PRESETS[2].product;
const dfw = deriveRequirements(fw);
const vtol = PRESETS[3].product;
const dv = deriveRequirements(vtol);
check('fixed-wing static T/W computed', near(dfw.twrRated, 28 / (8 * G), 1e-6) && dfw.cruiseThrustTotalN > 0, `T/W=${dfw.twrRated.toFixed(2)}, cruise drag=${dfw.cruiseThrustTotalN.toFixed(2)} N`);
check('fixed-wing stall margin check present', dfw.checks.some((c) => c.id === 'stall'), `${dfw.cruiseToStall.toFixed(2)}× stall`);
check('vtol cruise and hover power both computed', dv.cruisePowerW > 0 && dv.totalHoverPowerW > dv.cruisePowerW, `cruise ${dv.cruisePowerW.toFixed(0)} W, hover ${dv.totalHoverPowerW.toFixed(0)} W`);
check('no preset fails a requirement check', PRESETS.every((p) => deriveRequirements(p.product).overall !== 'fail'), PRESETS.map((p) => `${p.id}:${deriveRequirements(p.product).overall}`).join(' '));
check('hot-and-high raises site thrust-to-weight check', (() => {
  const hot = deriveRequirements({ ...cargo, altitudeM: cargo.altitudeM + 1500, ambientC: 42 });
  return hot.twrSite < dc.twrSite && hot.estimatedWindingTempC > dc.estimatedWindingTempC;
})());

// ---- Load cell selection ---------------------------------------------------
check('load cell survey quad is 5 kg', selectLoadCell(18).capacityKg === 5, `required ${selectLoadCell(18).requiredN.toFixed(1)} N`);
check('load cell cargo hexa is 10 kg', selectLoadCell(65).capacityKg === 10, `required ${selectLoadCell(65).requiredN.toFixed(1)} N`);
for (const preset of PRESETS) {
  const d = deriveRequirements(preset.product);
  const cell = selectLoadCell(preset.product.maxThrustPerMotorN);
  check(`load cell covers 1.5x thrust: ${preset.id}`, cell.capacityKg * G >= preset.product.maxThrustPerMotorN * 1.5 - 1e-6, `${cell.capacityKg} kg = ${(cell.capacityKg * G).toFixed(1)} N`);
  const layout = buildSensorLayout(preset.product, d);
  check(`sensor layout generated: ${preset.id}`, layout.totalChannels >= 12 && layout.channels.length >= 8 && layout.totalUsd > 150, `${layout.channels.length} line items, ${layout.totalChannels} channels, ${layout.aggregateRateHz} Hz aggregate, $${layout.totalUsd.toFixed(0)}`);
  const tests = buildVirtualTests(preset.product, d);
  const ids = tests.map((t) => t.id);
  check(`test matrix generated: ${preset.id}`, tests.length === 8 && ['static-thrust-sweep', 'thermal-soak', 'wind-shear', 'motor-out', 'partial-thrust-loss', 'battery-reserve', 'hot-and-high', 'cooling-fault'].every((id) => ids.includes(id)), `${tests.length} scenarios, ${tests.filter((t) => t.flyable).length} flyable`);
}

// ---- Twin simulation checks ------------------------------------------------
for (const preset of PRESETS) {
  const product: ProductInput = preset.product;
  const d = deriveRequirements(product);
  const tests = buildVirtualTests(product, d);
  const byId = (id: string) => tests.find((t) => t.id === id)!;
  console.log(`\n=== ${product.name} (${product.airframe}, ${product.motorCount} motors) ===`);

  const nominal = runTwin(product, { ...byId('wind-shear').sim, windSteadyMs: 0, gustPeakMs: 0, shear: false });
  const ns = nominal.live.summary;
  check(`${preset.id} nominal mission completes`, ns.missionCompleted && !ns.abortTriggered && !ns.detected, `land ${fmt(ns.landingTimeS, 1)} s, tilt ${fmt(ns.maxTiltDeg, 1)}°, temp ${fmt(ns.maxWindingTempC, 1)} °C, min cell ${fmt(ns.minCellV, 2)} V, energy ${fmt(ns.energyUsedWh, 1)} Wh`);
  check(`${preset.id} nominal has no false detection`, nominal.live.events.filter((e) => e.kind === 'detect').length === 0);

  const shear = runTwin(product, byId('wind-shear').sim);
  const ss = shear.live.summary;
  console.log(`  wind-shear: land=${fmt(ss.landingTimeS, 1)} s, abort=${ss.abortTriggered}, detect=${ss.detected}, maxTilt=${fmt(ss.maxTiltDeg, 1)}°, maxLoss=${fmt(ss.maxAltitudeLossM, 2)} m, maxResidual=${fmt(ss.maxResidualPct, 1)}%`);
  check(`${preset.id} wind shear lands without abort`, ss.landed && !ss.abortTriggered, `tilt ${fmt(ss.maxTiltDeg, 1)}°`);
  check(`${preset.id} wind shear stays below 40 deg`, ss.maxTiltDeg <= 40, `${fmt(ss.maxTiltDeg, 1)}°`);
  check(`${preset.id} wind shear altitude loss under 3 m`, ss.maxAltitudeLossM <= 3, `${fmt(ss.maxAltitudeLossM, 2)} m`);

  const mot = runTwin(product, byId('motor-out').sim);
  const ms = mot.live.summary;
  const mStart = byId('motor-out').sim.fault!.startS;
  console.log(`  motor-out: detect=${fmt(ms.detectionTimeS, 2)} s (react ${fmt(ms.reactionTimeS, 2)} s), abort=${ms.abortTriggered}, recovered=${ms.recovered}, missionComplete=${ms.missionCompleted}, land=${fmt(ms.landingTimeS, 1)} s, descent=${fmt(ms.maxDescentRateMs, 2)} m/s, maxResidual=${fmt(ms.maxResidualPct, 1)}%`);
  check(`${preset.id} motor-out detected`, ms.detected && ms.detectionTimeS !== null, `t=${fmt(ms.detectionTimeS, 2)} s`);
  check(`${preset.id} motor-out detected within 0.6 s`, ms.detectionTimeS !== null && ms.detectionTimeS - mStart <= 0.6, `${fmt(ms.detectionTimeS !== null ? ms.detectionTimeS - mStart : null, 2)} s`);
  check(`${preset.id} motor-out ends on the ground`, ms.landed, `land ${fmt(ms.landingTimeS, 1)} s`);
  if (product.motorCount >= 6 && product.airframe === 'multirotor') {
    check(`${preset.id} motor-out recovered on remaining motors`, ms.recovered && ms.missionCompleted && !ms.abortTriggered, `recover ${fmt(ms.recoverTimeS, 2)} s, land ${fmt(ms.landingTimeS, 1)} s`);
  } else {
    check(`${preset.id} motor-out aborts`, ms.abortTriggered && !ms.missionCompleted, `abort at ${fmt(ms.abortTimeS, 2)} s`);
    check(`${preset.id} motor-out descent ≤ 2.5 m/s`, ms.maxDescentRateMs <= 2.5, `${fmt(ms.maxDescentRateMs, 2)} m/s`);
    check(`${preset.id} motor-out touchdown within 32 s of fault`, ms.landingTimeS !== null && ms.landingTimeS - mStart <= 32, `${fmt(ms.landingTimeS !== null ? ms.landingTimeS - mStart : null, 1)} s`);
  }

  const part = runTwin(product, byId('partial-thrust-loss').sim);
  const ps = part.live.summary;
  const pStart = byId('partial-thrust-loss').sim.fault!.startS;
  console.log(`  partial-loss: detect=${fmt(ps.detectionTimeS, 2)} s, abort=${ps.abortTriggered}, recovered=${ps.recovered}, missionComplete=${ps.missionCompleted}, maxLoss=${fmt(ps.maxAltitudeLossM, 2)} m, maxTilt=${fmt(ps.maxTiltDeg, 1)}°, motorRes=${fmt(ps.maxMotorResidualPct, 0)}%`);
  check(`${preset.id} partial loss detected`, ps.detected && ps.detectionTimeS !== null && ps.detectionTimeS - pStart <= 1.05, `t=${fmt(ps.detectionTimeS, 2)} s`);
  check(`${preset.id} partial loss recovered`, ps.recovered && ps.missionCompleted && !ps.abortTriggered, `recover ${fmt(ps.recoverTimeS, 2)} s`);
  check(`${preset.id} partial loss altitude loss ≤ 3 m`, ps.maxAltitudeLossM <= 3, `${fmt(ps.maxAltitudeLossM, 2)} m`);

  const bat = runTwin(product, byId('battery-reserve').sim);
  const bs = bat.live.summary;
  console.log(`  battery-reserve: detect=${fmt(bs.detectionTimeS, 2)} s, abort=${bs.abortTriggered}, land=${fmt(bs.landingTimeS, 1)} s, minCell=${fmt(bs.minCellV, 2)} V, descent=${fmt(bs.maxDescentRateMs, 2)} m/s`);
  check(`${preset.id} battery reserve detected and aborted`, bs.detected && bs.abortTriggered, `detect ${fmt(bs.detectionTimeS, 2)} s`);
  check(`${preset.id} battery reserve lands before cell floor`, bs.landed && bs.minCellV >= 3.2, `min cell ${fmt(bs.minCellV, 2)} V, land ${fmt(bs.landingTimeS, 1)} s`);

  const hot = runTwin(product, byId('hot-and-high').sim);
  const hs = hot.live.summary;
  console.log(`  hot-and-high: missionComplete=${hs.missionCompleted}, abort=${hs.abortTriggered}, detect=${hs.detected}, maxTemp=${fmt(hs.maxWindingTempC, 1)} °C (limit ${d.thermalLimitC}), maxTilt=${fmt(hs.maxTiltDeg, 1)}°, maxLoss=${fmt(hs.maxAltitudeLossM, 2)} m`);
  check(`${preset.id} hot-and-high completes without abort`, hs.missionCompleted && !hs.abortTriggered, `land ${fmt(hs.landingTimeS, 1)} s`);
  check(`${preset.id} hot-and-high stays under thermal limit`, hs.maxWindingTempC <= d.thermalLimitC, `${fmt(hs.maxWindingTempC, 1)} / ${d.thermalLimitC} °C`);

  const cool = runTwin(product, byId('cooling-fault').sim);
  const cs = cool.live.summary;
  console.log(`  cooling-fault: detect=${fmt(cs.detectionTimeS, 2)} s, abort=${cs.abortTriggered}, landed=${cs.landed}, maxTemp=${fmt(cs.maxWindingTempC, 1)} °C, land=${fmt(cs.landingTimeS, 1)} s`);
  check(`${preset.id} cooling fault lands safely`, cs.landed && cs.maxWindingTempC <= d.thermalLimitC + 8, `max temp ${fmt(cs.maxWindingTempC, 1)} °C, abort=${cs.abortTriggered}`);
  if (preset.id === 'cargo-hexa') {
    check('cargo-hexa cooling fault triggers over-temp abort', cs.detected && cs.abortTriggered, `detect ${fmt(cs.detectionTimeS, 2)} s`);
  }

  const again = runTwin(product, byId('wind-shear').sim);
  check(`${preset.id} simulation is deterministic`, again.live.summary.landingTimeS === ss.landingTimeS && again.live.summary.maxTiltDeg === ss.maxTiltDeg);
}

// Baseline residual check: live deviates from the digital twin after a fault.
const res = runTwin(PRESETS[1].product, buildVirtualTests(PRESETS[1].product, dc).find((t) => t.id === 'motor-out')!.sim);
const faultIdx = res.live.samples.findIndex((s) => s.residualPct > 10);
check('twin baseline shows a thrust residual after motor-out', faultIdx > 0 && res.live.samples[faultIdx].baseThrustN > res.live.samples[faultIdx].thrustN, `first residual at t=${fmt(res.live.samples[faultIdx]?.t, 1)} s`);
check('baseline has zero residual throughout', res.baseline.samples.every((s) => Math.abs(s.residualPct) < 0.01));

console.log(failures === 0 ? '\nALL ENGINE CHECKS PASSED' : `\n${failures} ENGINE CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
