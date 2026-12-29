import '@fontsource-variable/space-grotesk';
import '@fontsource-variable/jetbrains-mono';
import './testbed.css';
import { useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, Download } from 'lucide-react';
import brandLogo from './aetheron-logo.svg';
import {
  AIRFRAME_LABELS,
  CATEGORY_LABELS,
  MISSION_LABELS,
  PROPULSION_LABELS,
  type AirframeClass,
  type Derived,
  type MissionProfileId,
  type ProductInput,
  type PropulsionType,
  type TestScenario,
} from './types';
import { PRESETS, clampProductNumber, deriveRequirements } from './requirements';
import { benchPrediction, buildSensorLayout, buildVirtualTests } from './scenarios';
import { buildReport, downloadTextFile, type BenchEntry, type TwinReport } from './export';
import { NumberField, SelectField, SeverityPill, Sparkline, StatusIcon, StatusPill, TextField, fmt } from './ui';
import { TwinDashboard } from './Twin';

type TabId = 'product' | 'tests' | 'rig' | 'twin';

const TABS: { id: TabId; label: string; step: string }[] = [
  { id: 'product', label: 'Product', step: '1' },
  { id: 'tests', label: 'Virtual tests', step: '2' },
  { id: 'rig', label: 'Sensor rig', step: '3' },
  { id: 'twin', label: 'Digital twin', step: '4' },
];

const AIRFRAME_OPTIONS: { value: AirframeClass; label: string }[] = [
  { value: 'multirotor', label: 'Multirotor' },
  { value: 'fixed-wing', label: 'Fixed-wing' },
  { value: 'vtol', label: 'VTOL' },
];
const PROPULSION_OPTIONS: { value: PropulsionType; label: string }[] = [
  { value: 'electric', label: 'Electric' },
  { value: 'hybrid', label: 'Hybrid-electric' },
  { value: 'gas', label: 'Gas' },
];
const MISSION_OPTIONS: { value: MissionProfileId; label: string }[] = (
  Object.keys(MISSION_LABELS) as MissionProfileId[]
).map((m) => ({ value: m, label: MISSION_LABELS[m] }));

function parseOrNull(text: string): number | null {
  if (text.trim() === '') return null;
  const v = Number.parseFloat(text);
  return Number.isFinite(v) ? v : null;
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'product';
}

function deltaPct(measured: number | null, predicted: number): number | null {
  if (measured === null || predicted === 0) return null;
  return ((measured - predicted) / predicted) * 100;
}

function benchStatus(delta: number | null, warn: number, fail: number): 'ok' | 'warn' | 'fail' | 'na' {
  if (delta === null) return 'na';
  const a = Math.abs(delta);
  if (a <= warn) return 'ok';
  if (a <= fail) return 'warn';
  return 'fail';
}

function ProductForm({ product, onChange }: { product: ProductInput; onChange: (patch: Partial<ProductInput>) => void }): ReactNode {
  return (
    <div className="panel form-panel">
      <h2 className="panel-title">Product parameters</h2>
      <p className="panel-lead">Every field feeds the requirement model. Change a value and the test matrix, sensor rig and twin re-derive.</p>

      <div className="form-section">
        <h3>Vehicle and mission</h3>
        <div className="form-grid">
          <TextField label="Product name" value={product.name} onChange={(v) => onChange({ name: v })} />
          <SelectField label="Airframe class" value={product.airframe} options={AIRFRAME_OPTIONS} onChange={(v) => onChange({ airframe: v })} />
          <SelectField label="Propulsion type" value={product.propulsion} options={PROPULSION_OPTIONS} onChange={(v) => onChange({ propulsion: v })} />
          <SelectField label="Mission profile" value={product.mission} options={MISSION_OPTIONS} onChange={(v) => onChange({ mission: v })} />
        </div>
      </div>

      <div className="form-section">
        <h3>Mass and thrust</h3>
        <div className="form-grid">
          <NumberField label="Motors / propulsors" value={product.motorCount} min={1} max={12} step={1} onChange={(v) => onChange({ motorCount: v })} />
          <NumberField label="Maximum take-off mass" unit="kg" value={product.mtowKg} min={0.2} max={2000} step={0.1} onChange={(v) => onChange({ mtowKg: v })} />
          <NumberField label="Payload mass" unit="kg" value={product.payloadKg} min={0} max={product.mtowKg} step={0.1} onChange={(v) => onChange({ payloadKg: v })} />
          <NumberField label="Max static thrust per motor" unit="N" value={product.maxThrustPerMotorN} min={0.5} max={5000} step={0.5} onChange={(v) => onChange({ maxThrustPerMotorN: v })} />
          <NumberField label="Propeller / rotor diameter" unit="in" value={product.propDiameterIn} min={3} max={80} step={0.5} onChange={(v) => onChange({ propDiameterIn: v })} />
          <NumberField label="Wing area (0 for multirotor)" unit="m²" value={product.wingAreaM2} min={0} max={60} step={0.05} onChange={(v) => onChange({ wingAreaM2: v })} />
        </div>
      </div>

      <div className="form-section">
        <h3>Energy and flight envelope</h3>
        <div className="form-grid">
          <NumberField label="Battery series cells (0 = fuel)" unit="S" value={product.batteryCells} min={0} max={24} step={1} onChange={(v) => onChange({ batteryCells: v })} />
          <NumberField label="Battery capacity" unit="mAh" value={product.batteryMah} min={0} max={100000} step={100} onChange={(v) => onChange({ batteryMah: v })} />
          <NumberField label="Cruise speed" unit="m/s" value={product.cruiseSpeedMs} min={1} max={120} step={0.5} onChange={(v) => onChange({ cruiseSpeedMs: v })} />
          <NumberField label="Target endurance" unit="min" value={product.enduranceMin} min={1} max={600} step={1} onChange={(v) => onChange({ enduranceMin: v })} />
          <NumberField label="Rated maximum wind" unit="m/s" value={product.maxWindMs} min={0} max={40} step={0.5} onChange={(v) => onChange({ maxWindMs: v })} />
          <NumberField label="Site ambient temperature" unit="°C" value={product.ambientTempC} min={-40} max={60} step={1} onChange={(v) => onChange({ ambientTempC: v })} />
          <NumberField label="Site altitude" unit="m" value={product.altitudeM} min={0} max={6000} step={50} onChange={(v) => onChange({ altitudeM: v })} />
        </div>
      </div>
    </div>
  );
}

function RequirementPanel({ product, d }: { product: ProductInput; d: Derived }): ReactNode {
  const kpis: { label: string; value: string; note: string }[] = [
    { label: 'Weight', value: `${fmt(d.weightN, 1)} N`, note: `${fmt(product.mtowKg, 2)} kg MTOW` },
    {
      label: product.airframe === 'fixed-wing' ? 'Cruise thrust (total)' : 'Hover thrust / motor',
      value: product.airframe === 'fixed-wing' ? `${fmt(d.cruiseThrustTotalN, 1)} N` : `${fmt(d.hoverThrustPerMotorN, 2)} N`,
      note: `${d.motorCount} motor${d.motorCount === 1 ? '' : 's'} · ${fmt(product.propDiameterIn, 1)} in disc`,
    },
    { label: 'Max thrust total (rated)', value: `${fmt(d.maxTotalThrustRatedN, 1)} N`, note: `at site: ${fmt(d.maxTotalThrustSiteN, 1)} N` },
    {
      label: product.airframe === 'fixed-wing' ? 'Static thrust-to-weight' : 'Thrust-to-weight',
      value: `${fmt(d.twrRated, 2)} ×`,
      note: `at site: ${fmt(d.twrSite, 2)} ×`,
    },
    { label: 'Endurance estimate', value: `${fmt(d.estimatedEnduranceMin, 1)} min`, note: `target ${fmt(product.enduranceMin, 0)} min · ${fmt(d.usableEnergyWh, 0)} Wh usable` },
    { label: 'Peak pack current', value: `${fmt(d.packPeakCurrentA, 0)} A`, note: `pack rating ${fmt(d.packMaxCurrentA, 0)} A (${d.airframe === 'fixed-wing' ? '1' : d.motorCount} × ${fmt(d.peakCurrentPerMotorA, 1)} A)` },
    { label: 'Estimated winding temp', value: `${fmt(d.estimatedWindingTempC, 0)} °C`, note: `limit ${d.thermalLimitC} °C · rise ${fmt(d.windingRiseC, 0)} °C` },
    { label: 'Tilt in rated wind', value: `${fmt(d.tiltAtMaxWindDeg, 0)}°`, note: `${fmt(product.maxWindMs, 1)} m/s · density ${fmt(d.densityRatio * 100, 0)}%` },
  ];

  return (
    <div className="req-column">
      <div className="kpi-grid">
        {kpis.map((k) => (
          <div className="kpi" key={k.label}>
            <span className="kpi-label">{k.label}</span>
            <span className="kpi-value">{k.value}</span>
            <span className="kpi-note">{k.note}</span>
          </div>
        ))}
      </div>

      <div className="panel">
        <div className="panel-head">
          <h2 className="panel-title">Requirement checks</h2>
          <StatusPill status={d.overall} />
        </div>
        <p className="panel-lead">
          {AIRFRAME_LABELS[product.airframe]} · {PROPULSION_LABELS[product.propulsion]} · {d.motorCount} motor{d.motorCount === 1 ? '' : 's'} ·{' '}
          {MISSION_LABELS[product.mission]} at {fmt(product.altitudeM, 0)} m and {fmt(product.ambientTempC, 0)} °C.
        </p>
        <div className="check-list">
          {d.checks.map((c) => (
            <div className="check-row" key={c.id}>
              <StatusIcon status={c.status} />
              <div className="check-main">
                <div className="check-top">
                  <strong>{c.label}</strong>
                  <span className="check-value">{c.value}</span>
                </div>
                <div className="check-limit">Limit: {c.limit}</div>
                <div className="check-note">{c.note}</div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function BenchValidation({
  product,
  d,
  bench,
  onChange,
}: {
  product: ProductInput;
  d: Derived;
  bench: { peakThrustN: string; peakCurrentA: string; steadyTempC: string };
  onChange: (patch: Partial<{ peakThrustN: string; peakCurrentA: string; steadyTempC: string }>) => void;
}): ReactNode {
  const pred = benchPrediction(product, d, 100);
  const thrust = parseOrNull(bench.peakThrustN);
  const current = parseOrNull(bench.peakCurrentA);
  const temp = parseOrNull(bench.steadyTempC);
  const dThrust = deltaPct(thrust, pred.thrustN);
  const dCurrent = deltaPct(current, pred.currentA);
  const dTemp = temp !== null ? temp - d.estimatedWindingTempC : null;
  const sThrust = benchStatus(dThrust, 10, 20);
  const sCurrent = benchStatus(dCurrent, 12, 25);
  const sTemp = benchStatus(dTemp, 10, 20);

  return (
    <div className="panel bench-panel">
      <h2 className="panel-title">Bench validation — static thrust data entry</h2>
      <p className="panel-lead">
        Run the <strong>Static thrust sweep</strong> on the physical rig, then enter the measured full-throttle values here. The report compares them with the
        momentum-theory prediction at the site density ({fmt(d.densityRatio * 100, 0)}% of sea-level standard).
      </p>
      <div className="bench-grid">
        <div className="bench-cell">
          <NumberField label="Measured peak thrust" unit="N" value={thrust ?? 0} min={0} max={100000} step={0.1} onChange={(v) => onChange({ peakThrustN: String(v) })} />
          <div className="bench-pred">
            Predicted <strong>{fmt(pred.thrustN, 2)} N</strong> · delta <strong>{dThrust === null ? '—' : `${dThrust >= 0 ? '+' : ''}${fmt(dThrust, 1)}%`}</strong>
          </div>
          <div className="bench-status">
            <StatusIcon status={sThrust} /> <span>within ±10% is a pass</span>
          </div>
        </div>
        <div className="bench-cell">
          <NumberField label="Measured peak current" unit="A" value={current ?? 0} min={0} max={10000} step={0.1} onChange={(v) => onChange({ peakCurrentA: String(v) })} />
          <div className="bench-pred">
            Predicted <strong>{fmt(pred.currentA, 2)} A</strong> · delta <strong>{dCurrent === null ? '—' : `${dCurrent >= 0 ? '+' : ''}${fmt(dCurrent, 1)}%`}</strong>
          </div>
          <div className="bench-status">
            <StatusIcon status={sCurrent} /> <span>within ±12% is a pass</span>
          </div>
        </div>
        <div className="bench-cell">
          <NumberField label="Measured steady winding temp" unit="°C" value={temp ?? 0} min={-40} max={400} step={1} onChange={(v) => onChange({ steadyTempC: String(v) })} />
          <div className="bench-pred">
            Estimated <strong>{fmt(d.estimatedWindingTempC, 1)} °C</strong> · difference <strong>{dTemp === null ? '—' : `${dTemp >= 0 ? '+' : ''}${fmt(dTemp, 1)} °C`}</strong>
          </div>
          <div className="bench-status">
            <StatusIcon status={sTemp} /> <span>limit {d.thermalLimitC} °C</span>
          </div>
        </div>
      </div>
      <div className="btn-row">
        <button type="button" className="btn btn-sm" onClick={() => onChange({ peakThrustN: '', peakCurrentA: '', steadyTempC: '' })}>
          Clear measured values
        </button>
      </div>
    </div>
  );
}

function TestsTab({
  product,
  d,
  tests,
  onOpenTwin,
  bench,
  onBenchChange,
}: {
  product: ProductInput;
  d: Derived;
  tests: TestScenario[];
  onOpenTwin: (id: string) => void;
  bench: { peakThrustN: string; peakCurrentA: string; steadyTempC: string };
  onBenchChange: (patch: Partial<{ peakThrustN: string; peakCurrentA: string; steadyTempC: string }>) => void;
}): ReactNode {
  const flyable = tests.filter((t) => t.flyable).length;
  const extreme = tests.filter((t) => t.severity === 'extreme').length;
  return (
    <div className="tests">
      <div className="summary-strip">
        <div><span>Tests generated</span><strong>{tests.length}</strong></div>
        <div><span>Flyable in twin</span><strong>{flyable}</strong></div>
        <div><span>Bench tests</span><strong>{tests.length - flyable}</strong></div>
        <div><span>Extreme severity</span><strong>{extreme}</strong></div>
        <div><span>Rig load cell</span><strong>{fmt(buildSensorLayout(product, d).loadCell.capacityKg, 0)} kg</strong></div>
      </div>

      <div className="test-grid">
        {tests.map((t) => (
          <article className="panel test-card" key={t.id}>
            <header className="test-head">
              <div>
                <h3>{t.name}</h3>
                <span className="test-meta">
                  {CATEGORY_LABELS[t.category]} · {fmt(t.durationS, 0)} s
                </span>
              </div>
              <SeverityPill severity={t.severity} />
            </header>
            <p className="test-objective">{t.objective}</p>
            <div className="param-grid">
              {t.parameters.map((p) => (
                <div className="param" key={p.label}>
                  <span>{p.label}</span>
                  <strong>{p.value}</strong>
                </div>
              ))}
            </div>
            <div className="stimulus">
              <div className="stimulus-head">
                <span>{t.stimulus.label}</span>
                <span className="stimulus-unit">{t.stimulus.unit}</span>
              </div>
              <Sparkline points={t.stimulus.points} unit={t.stimulus.unit} />
            </div>
            <div className="criteria">
              <span className="criteria-title">Pass criteria</span>
              <ul>
                {t.passCriteria.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
            <footer className="test-foot">
              {t.flyable ? (
                <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpenTwin(t.id)}>
                  Open in Digital Twin <ArrowRight size={14} />
                </button>
              ) : (
                <span className="bench-tag">Bench test — see sensor rig for the layout</span>
              )}
            </footer>
          </article>
        ))}
      </div>

      <BenchValidation product={product} d={d} bench={bench} onChange={onBenchChange} />
    </div>
  );
}

function RigTab({ product, d, layout }: { product: ProductInput; d: Derived; layout: ReturnType<typeof buildSensorLayout> }): ReactNode {
  return (
    <div className="rig">
      <div className="summary-strip">
        <div><span>Load cell</span><strong>{layout.loadCell.capacityKg} kg</strong></div>
        <div><span>Channel count</span><strong>{layout.totalChannels}</strong></div>
        <div><span>Aggregate sample rate</span><strong>{fmt(layout.aggregateRateHz, 0)} Hz</strong></div>
        <div><span>Phase 1 software</span><strong>$0</strong></div>
        <div><span>Phase 2 kit total</span><strong>${fmt(layout.totalUsd, 0)}</strong></div>
      </div>

      <section className="panel">
        <h2 className="panel-title">Recommended sensor channels</h2>
        <p className="panel-lead">
          Selected for {product.name}: peak thrust per motor {fmt(product.maxThrustPerMotorN, 1)} N, peak current per motor {fmt(d.peakCurrentPerMotorA, 1)} A,
          peak pack current {fmt(d.packPeakCurrentA, 0)} A. The {layout.loadCell.capacityKg} kg {layout.loadCell.style} load cell covers {fmt(layout.loadCell.requiredN, 1)} N
          (1.5× peak) with a full scale of {fmt(layout.loadCell.capacityKg * 9.80665, 0)} N.
        </p>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Quantity</th>
                <th>Sensor / part</th>
                <th>Range</th>
                <th className="num">Rate (Hz)</th>
                <th className="num">Qty</th>
                <th>Placement</th>
                <th>Purpose</th>
                <th className="num">Unit (USD)</th>
                <th className="num">Line (USD)</th>
              </tr>
            </thead>
            <tbody>
              {layout.channels.map((c) => (
                <tr key={c.id}>
                  <td><strong>{c.quantity}</strong></td>
                  <td>{c.part}</td>
                  <td>{c.range}</td>
                  <td className="num">{c.rateHz > 0 ? fmt(c.rateHz, 0) : '—'}</td>
                  <td className="num">{c.qty}</td>
                  <td>{c.placement}</td>
                  <td>{c.purpose}</td>
                  <td className="num">{fmt(c.unitCostUsd, 2)}</td>
                  <td className="num">{fmt(c.unitCostUsd * c.qty, 2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="rig-lower">
        <section className="panel">
          <h2 className="panel-title">Mounting and calibration</h2>
          <ul className="note-list">
            {layout.mounting.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </section>
        <section className="panel">
          <h2 className="panel-title">Rig notes</h2>
          <ul className="note-list">
            {layout.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </section>
      </div>

      <div className="rig-lower">
        <section className="panel budget-panel">
          <h2 className="panel-title">Phase 2 budget — one test rig</h2>
          <table className="budget-table">
            <tbody>
              <tr>
                <td>Phase 1 software suite (browser only, no backend)</td>
                <td className="num">${fmt(layout.softwareCostUsd, 2)}</td>
              </tr>
              <tr>
                <td>Sensors, load cell, DAQ, calibration and stand hardware</td>
                <td className="num">${fmt(layout.hardwareCostUsd, 2)}</td>
              </tr>
              <tr>
                <td>Contingency (12%)</td>
                <td className="num">${fmt(layout.contingencyUsd, 2)}</td>
              </tr>
              <tr className="budget-total">
                <td>Total per rig</td>
                <td className="num">${fmt(layout.totalUsd, 2)}</td>
              </tr>
            </tbody>
          </table>
          <p className="small-note">Estimate in USD for prototype quantities. Add shipping, duty and one spare of each sensor for a full campaign.</p>
        </section>
        <section className="panel">
          <h2 className="panel-title">Software and hosting costs</h2>
          <ul className="note-list">
            {layout.softwareNotes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

export function App(): ReactNode {
  const [presetId, setPresetId] = useState<string>(PRESETS[0].id);
  const [product, setProduct] = useState<ProductInput>(PRESETS[0].product);
  const [tab, setTab] = useState<TabId>('product');
  const [twinRequest, setTwinRequest] = useState<{ id: string; nonce: number }>({ id: 'wind-shear', nonce: 0 });
  const [twinReport, setTwinReport] = useState<TwinReport | null>(null);
  const [bench, setBench] = useState({ peakThrustN: '', peakCurrentA: '', steadyTempC: '' });

  const derived = useMemo(() => deriveRequirements(product), [product]);
  const scenarios = useMemo(() => buildVirtualTests(product, derived), [product, derived]);
  const layout = useMemo(() => buildSensorLayout(product, derived), [product, derived]);

  const updateProduct = (patch: Partial<ProductInput>) => {
    setPresetId('custom');
    setProduct((prev) => clampProductNumber({ ...prev, ...patch }));
  };

  const choosePreset = (id: string) => {
    const preset = PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setPresetId(id);
    setProduct(preset.product);
    setBench({ peakThrustN: '', peakCurrentA: '', steadyTempC: '' });
  };

  const openTwin = (id: string) => {
    setTwinRequest((prev) => ({ id, nonce: prev.nonce + 1 }));
    setTab('twin');
  };

  const exportReport = () => {
    const benchEntry: BenchEntry = {
      peakThrustN: parseOrNull(bench.peakThrustN),
      peakCurrentA: parseOrNull(bench.peakCurrentA),
      steadyTempC: parseOrNull(bench.steadyTempC),
    };
    const markdown = buildReport({ product, derived, tests: scenarios, layout, twin: twinReport, bench: benchEntry });
    downloadTextFile(`Aetheron-Test-Report-${slug(product.name)}.md`, markdown);
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <img className="brand-logo" src={brandLogo} alt="Aetheron Engineering" />
          <div className="brand-divider" />
          <div className="brand-copy">
            <h1 className="brand-title">Adaptive Test Environment &amp; UAV Autonomy Suite</h1>
            <span className="brand-sub">Aetheron Engineering · Technology Division</span>
          </div>
        </div>
        <nav className="tabs" aria-label="Workflow steps">
          {TABS.map((t) => (
            <button key={t.id} type="button" className={`tab ${tab === t.id ? 'is-active' : ''}`} onClick={() => setTab(t.id)}>
              <span className="tab-step">{t.step}</span>
              {t.label}
            </button>
          ))}
        </nav>
        <button type="button" className="btn btn-primary export-btn" onClick={exportReport}>
          <Download size={15} /> Export R&amp;D report
        </button>
      </header>

      {tab === 'product' ? (
        <>
          <div className="preset-row">
            <span className="preset-label">Start from a product</span>
            {PRESETS.map((p) => (
              <button key={p.id} type="button" className={`preset-btn ${presetId === p.id ? 'is-active' : ''}`} title={p.description} onClick={() => choosePreset(p.id)}>
                {p.label}
              </button>
            ))}
            {presetId === 'custom' ? <span className="preset-custom">Custom product</span> : null}
          </div>
          <div className="product-layout">
            <ProductForm product={product} onChange={updateProduct} />
            <RequirementPanel product={product} d={derived} />
          </div>
        </>
      ) : null}

      {tab === 'tests' ? (
        <TestsTab product={product} d={derived} tests={scenarios} onOpenTwin={openTwin} bench={bench} onBenchChange={(patch) => setBench((prev) => ({ ...prev, ...patch }))} />
      ) : null}

      {tab === 'rig' ? <RigTab product={product} d={derived} layout={layout} /> : null}

      {tab === 'twin' ? (
        <TwinDashboard
          product={product}
          tests={scenarios}
          request={twinRequest}
          onReport={(report: TwinReport | null) => setTwinReport(report)}
        />
      ) : null}

      <footer className="app-footer">
        <span>Aetheron Engineering · Adaptive Test Environment &amp; UAV Autonomy Suite</span>
        <span>Preliminary design aid. Confirm sensor selection, limits and test results on a restrained stand before flight.</span>
      </footer>
    </div>
  );
}

