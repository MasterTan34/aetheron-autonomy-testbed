import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  BatteryWarning,
  Flame,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  Wind,
  XCircle,
} from 'lucide-react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { FAULT_LABELS, type ProductInput, type SimSettings, type TestScenario, type TwinResult } from './types';
import { deriveRequirements } from './requirements';
import { nominalSettings, runTwin } from './sim';
import type { TwinReport } from './export';
import { StateBadge, fmt } from './ui';

const NOMINAL_ID = 'nominal';

function settingsFor(product: ProductInput, id: string, tests: TestScenario[]): SimSettings {
  if (id === NOMINAL_ID) return nominalSettings(product);
  const t = tests.find((x) => x.id === id) ?? tests.find((x) => x.flyable) ?? tests[0];
  return t.sim;
}

function nameFor(id: string, tests: TestScenario[]): string {
  if (id === NOMINAL_ID) return 'Nominal mission (no fault)';
  return tests.find((t) => t.id === id)?.name ?? id;
}

type InjectionKind = 'motor-out' | 'partial' | 'gust' | 'sag' | 'cooling' | 'clear';

export interface TwinProps {
  product: ProductInput;
  tests: TestScenario[];
  request: { id: string; nonce: number };
  onReport: (report: TwinReport | null) => void;
}

export function TwinDashboard({ product, tests, request, onReport }: TwinProps): ReactNode {
  const d = useMemo(() => deriveRequirements(product), [product]);
  const flyable = useMemo(() => tests.filter((t) => t.flyable), [tests]);
  const [selectedId, setSelectedId] = useState<string>(() => request.id || 'wind-shear');
  const [settings, setSettings] = useState<SimSettings>(() => settingsFor(product, request.id || 'wind-shear', tests));
  const [result, setResult] = useState<TwinResult>(() => runTwin(product, settingsFor(product, request.id || 'wind-shear', tests)));
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(2);
  const reportRef = useRef(onReport);
  reportRef.current = onReport;
  const nonceRef = useRef(request.nonce);

  // External request ("Open in Digital Twin" from the test matrix).
  useEffect(() => {
    if (request.nonce !== nonceRef.current) {
      nonceRef.current = request.nonce;
      setSelectedId(request.id);
    }
  }, [request]);

  // (Re)run whenever the product, selected scenario or external request changes.
  useEffect(() => {
    const s = settingsFor(product, selectedId, tests);
    const r = runTwin(product, s);
    setSettings(s);
    setResult(r);
    setCursor(0);
    setPlaying(false);
    reportRef.current({ scenarioName: nameFor(selectedId, tests), settings: s, result: r });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product, selectedId, request.nonce]);

  const samples = result.live.samples;
  const lastIndex = samples.length - 1;
  const idx = Math.min(cursor, lastIndex);
  const current = samples[idx];
  const finished = idx >= lastIndex;

  // Playback.
  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setCursor((c) => Math.min(c + speed, lastIndex));
    }, 100);
    return () => window.clearInterval(id);
  }, [playing, speed, lastIndex]);

  useEffect(() => {
    if (playing && cursor >= lastIndex) setPlaying(false);
  }, [cursor, lastIndex, playing]);

  const chartData = useMemo(() => {
    const stride = Math.max(1, Math.ceil((idx + 1) / 320));
    const rows: Record<string, number>[] = [];
    for (let i = 0; i <= idx; i += stride) {
      const s = samples[i];
      rows.push({
        t: Math.round(s.t * 10) / 10,
        thrust: s.thrustN,
        baseThrust: s.baseThrustN,
        alt: s.altitudeM,
        cmdAlt: s.altitudeCmdM,
        baseAlt: s.baseAltitudeM,
        residual: s.residualPct,
        temp: s.windingTempC,
        baseTemp: s.baseWindingTempC,
        roll: s.rollDeg,
        baseRoll: s.baseRollDeg,
      });
    }
    if (idx > 0 && idx % stride !== 0) {
      const s = samples[idx];
      rows.push({
        t: Math.round(s.t * 10) / 10,
        thrust: s.thrustN,
        baseThrust: s.baseThrustN,
        alt: s.altitudeM,
        cmdAlt: s.altitudeCmdM,
        baseAlt: s.baseAltitudeM,
        residual: s.residualPct,
        temp: s.windingTempC,
        baseTemp: s.baseWindingTempC,
        roll: s.rollDeg,
        baseRoll: s.baseRollDeg,
      });
    }
    return rows;
  }, [samples, idx]);

  const visibleEvents = result.live.events.filter((e) => e.t <= current.t + 1e-6);
  const baseEvents = result.baseline.events;

  const restart = () => {
    setCursor(0);
  };

  const toggleRun = () => {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (finished) setCursor(0);
    setPlaying(true);
  };

  const inject = (kind: InjectionKind) => {
    if (kind === 'clear') {
      const s = settingsFor(product, selectedId, tests);
      const r = runTwin(product, s);
      setSettings(s);
      setResult(r);
      setCursor(0);
      setPlaying(false);
      reportRef.current({ scenarioName: nameFor(selectedId, tests), settings: s, result: r });
      return;
    }
    if (finished) return;
    const now = current.t;
    const next: SimSettings = { ...settings };
    if (kind === 'motor-out') next.fault = { type: 'motor-out', motorIndex: 0, startS: now, magnitude: 1 };
    if (kind === 'partial') next.fault = { type: 'thrust-loss', motorIndex: Math.min(1, d.motorCount - 1), startS: now, magnitude: 0.4 };
    if (kind === 'sag') next.fault = { type: 'battery-sag', motorIndex: 0, startS: now, magnitude: 2 };
    if (kind === 'cooling') next.fault = { type: 'thermal-derate', motorIndex: 0, startS: now, magnitude: 0.6 };
    if (kind === 'gust') {
      next.gustPeakMs = Math.max(6, Math.round(product.maxWindMs * 1.2));
      next.gustStartS = now;
      next.gustRiseS = 1.2;
      next.gustAxis = 'cross';
      next.shear = true;
    }
    const r = runTwin(product, next);
    setSettings(next);
    setResult(r);
    setCursor((c) => Math.min(c, r.live.samples.length - 1));
    reportRef.current({ scenarioName: `${nameFor(selectedId, tests)} (live injection)`, settings: next, result: r });
  };

  const summary = result.live.summary;
  const residualClass = Math.abs(current.residualPct) > 10 ? 'kpi-bad' : Math.abs(current.residualPct) > 4 ? 'kpi-warn' : 'kpi-ok';
  const tempLimit = d.thermalLimitC;
  const tempClass = current.windingTempC > tempLimit ? 'kpi-bad' : current.windingTempC > tempLimit - 15 ? 'kpi-warn' : 'kpi-ok';
  const siteMax = Math.max(d.maxThrustPerMotorSiteN, 0.1);

  const outcomeLabel = summary.missionCompleted
    ? summary.recovered
      ? 'Fault recovered, mission complete'
      : 'Mission complete'
    : summary.abortTriggered && summary.landed
      ? 'Abort triggered, landed safely'
      : summary.abortTriggered
        ? 'Abort triggered, not yet on the ground'
        : 'Mission not complete';

  const tooltipStyle = { fontSize: 12, borderRadius: 8, borderColor: '#dce4ee', background: '#ffffff' };
  const labelFmt = (v: unknown): string => `t = ${Number(v).toFixed(1)} s`;

  return (
    <div className="twin">
      <section className="panel twin-controls">
        <div className="control-row">
          <label className="field field-inline">
            <span className="field-label">Scenario</span>
            <select
              className="field-input"
              value={selectedId}
              onChange={(e) => {
                setSelectedId(e.target.value);
              }}
            >
              <option value={NOMINAL_ID}>Nominal mission (no fault)</option>
              {flyable.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <div className="btn-row">
            <button type="button" className="btn btn-primary" onClick={toggleRun}>
              {playing ? <Pause size={15} /> : <Play size={15} />}
              {playing ? 'Pause' : finished ? 'Replay' : 'Run'}
            </button>
            <button type="button" className="btn" onClick={restart}>
              <RotateCcw size={15} /> Restart
            </button>
            <div className="speed-group" role="group" aria-label="Playback speed">
              {[1, 2, 4].map((s) => (
                <button key={s} type="button" className={`speed-btn ${speed === s ? 'is-active' : ''}`} onClick={() => setSpeed(s)}>
                  {s}×
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="timeline-row">
          <span className="time-readout">
            t = {fmt(current.t, 1)} s / {fmt(settings.durationS, 0)} s
          </span>
          <input
            className="timeline"
            type="range"
            min={0}
            max={lastIndex}
            step={1}
            value={idx}
            aria-label="Mission timeline"
            onChange={(e) => {
              setPlaying(false);
              setCursor(Number(e.target.value));
            }}
          />
        </div>
        <div className="control-row inject-row">
          <span className="inject-label">Inject live (at t = {fmt(current.t, 1)} s):</span>
          <button type="button" className="btn btn-sm" disabled={finished} onClick={() => inject('motor-out')}>
            <ShieldAlert size={14} /> Motor 1 out
          </button>
          <button type="button" className="btn btn-sm" disabled={finished} onClick={() => inject('partial')}>
            <ShieldAlert size={14} /> Partial loss 40%
          </button>
          <button type="button" className="btn btn-sm" disabled={finished} onClick={() => inject('gust')}>
            <Wind size={14} /> Cross gust
          </button>
          <button type="button" className="btn btn-sm" disabled={finished} onClick={() => inject('sag')}>
            <BatteryWarning size={14} /> Sag 2 V
          </button>
          <button type="button" className="btn btn-sm" disabled={finished} onClick={() => inject('cooling')}>
            <Flame size={14} /> Cooling fault
          </button>
          <button type="button" className="btn btn-sm" onClick={() => inject('clear')}>
            <XCircle size={14} /> Clear injection
          </button>
        </div>
        <p className="inject-note">
          {settings.fault
            ? `Injected: ${FAULT_LABELS[settings.fault.type]}${settings.fault.type === 'battery-sag' ? ` (+${fmt(settings.fault.magnitude, 1)} V)` : settings.fault.type === 'thermal-derate' ? ' (cooling resistance ×2.2)' : ` on motor ${settings.fault.motorIndex + 1}, ${Math.round(settings.fault.magnitude * 100)}% loss`} at t = ${fmt(settings.fault.startS, 1)} s.`
            : settings.gustPeakMs > 0 && settings.gustStartS > 0.2 * settings.durationS
              ? `Injected: cross gust of ${fmt(settings.gustPeakMs, 0)} m/s at t = ${fmt(settings.gustStartS, 1)} s.`
              : 'No injected fault. The baseline (digital twin) is the same mission without fault, gust or thermal stress.'}
        </p>
      </section>

      <div className="kpi-grid twin-kpis">
        <div className="kpi">
          <span className="kpi-label">Autonomy state</span>
          <div className="kpi-value">
            <StateBadge state={current.state} />
          </div>
          <span className="kpi-note">{finished ? 'run finished' : playing ? 'running' : 'paused'}</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Altitude</span>
          <span className="kpi-value">{fmt(current.altitudeM, 1)} m</span>
          <span className="kpi-note">command {fmt(current.altitudeCmdM, 1)} m · twin {fmt(current.baseAltitudeM, 1)} m</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Total thrust</span>
          <span className="kpi-value">{fmt(current.thrustN, 1)} N</span>
          <span className="kpi-note">twin {fmt(current.baseThrustN, 1)} N · cmd {fmt(current.thrustCmdN, 1)} N</span>
        </div>
        <div className={`kpi ${residualClass}`}>
          <span className="kpi-label">Thrust residual</span>
          <span className="kpi-value">{fmt(current.residualPct, 1)}%</span>
          <span className="kpi-note">per-motor {fmt(current.motorResidualPct, 0)}% · detect at 10 / 12%</span>
        </div>
        <div className={`kpi ${tempClass}`}>
          <span className="kpi-label">Winding temperature</span>
          <span className="kpi-value">{fmt(current.windingTempC, 1)} °C</span>
          <span className="kpi-note">twin {fmt(current.baseWindingTempC, 1)} °C · limit {tempLimit} °C</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Cell voltage · SOC</span>
          <span className="kpi-value">{fmt(current.cellV, 2)} V</span>
          <span className="kpi-note">{fmt(current.socPct, 1)}% SOC · {fmt(current.currentA, 1)} A · {fmt(current.powerW, 0)} W</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Tilt</span>
          <span className="kpi-value">{fmt(current.rollDeg, 1)}°</span>
          <span className="kpi-note">twin {fmt(current.baseRollDeg, 1)}° · abort at 42°</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Energy used · wind</span>
          <span className="kpi-value">{fmt(current.energyUsedWh, 2)} Wh</span>
          <span className="kpi-note">{fmt(current.windMs, 1)} m/s wind (gust {fmt(current.gustMs, 1)} m/s)</span>
        </div>
      </div>

      <div className="chart-grid">
        <section className="panel chart-panel">
          <h3>Thrust: live vs digital twin</h3>
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={chartData} margin={{ top: 6, right: 12, left: -8, bottom: 0 }}>
              <CartesianGrid stroke="#e8edf3" />
              <XAxis dataKey="t" tick={{ fontSize: 11 }} tickFormatter={(v) => `${Math.round(Number(v))}`} minTickGap={28} />
              <YAxis tick={{ fontSize: 11 }} width={44} unit=" N" />
              <Tooltip contentStyle={tooltipStyle} labelFormatter={labelFmt} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Line type="monotone" dataKey="thrust" name="Live thrust" stroke="#246bce" strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line type="monotone" dataKey="baseThrust" name="Twin thrust" stroke="#7b899b" strokeWidth={1.6} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </section>
        <section className="panel chart-panel">
          <h3>Altitude: live, command and twin</h3>
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={chartData} margin={{ top: 6, right: 12, left: -8, bottom: 0 }}>
              <CartesianGrid stroke="#e8edf3" />
              <XAxis dataKey="t" tick={{ fontSize: 11 }} tickFormatter={(v) => `${Math.round(Number(v))}`} minTickGap={28} />
              <YAxis tick={{ fontSize: 11 }} width={44} unit=" m" />
              <Tooltip contentStyle={tooltipStyle} labelFormatter={labelFmt} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Line type="monotone" dataKey="alt" name="Live altitude" stroke="#246bce" strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line type="monotone" dataKey="baseAlt" name="Twin altitude" stroke="#7b899b" strokeWidth={1.6} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
              <Line type="monotone" dataKey="cmdAlt" name="Command" stroke="#1c7a4f" strokeWidth={1.3} strokeDasharray="2 3" dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </section>
        <section className="panel chart-panel">
          <h3>Thrust residual (fault monitor)</h3>
          <ResponsiveContainer width="100%" height={210}>
            <LineChart data={chartData} margin={{ top: 6, right: 12, left: -8, bottom: 0 }}>
              <CartesianGrid stroke="#e8edf3" />
              <XAxis dataKey="t" tick={{ fontSize: 11 }} tickFormatter={(v) => `${Math.round(Number(v))}`} minTickGap={28} />
              <YAxis tick={{ fontSize: 11 }} width={44} unit="%" />
              <Tooltip contentStyle={tooltipStyle} labelFormatter={labelFmt} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <ReferenceLine y={10} stroke="#b3263a" strokeDasharray="4 4" label={{ value: '10% trip', fontSize: 10, fill: '#b3263a', position: 'insideTopRight' }} />
              <Line type="monotone" dataKey="residual" name="Total thrust residual" stroke="#b3263a" strokeWidth={2} dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </section>
        <section className="panel chart-panel">
          <h3>Winding temperature: live vs twin</h3>
          <ResponsiveContainer width="100%" height={210}>
            <LineChart data={chartData} margin={{ top: 6, right: 12, left: -8, bottom: 0 }}>
              <CartesianGrid stroke="#e8edf3" />
              <XAxis dataKey="t" tick={{ fontSize: 11 }} tickFormatter={(v) => `${Math.round(Number(v))}`} minTickGap={28} />
              <YAxis tick={{ fontSize: 11 }} width={44} unit=" °C" />
              <Tooltip contentStyle={tooltipStyle} labelFormatter={labelFmt} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <ReferenceLine y={tempLimit} stroke="#8a5a00" strokeDasharray="4 4" label={{ value: `limit ${tempLimit} °C`, fontSize: 10, fill: '#8a5a00', position: 'insideTopRight' }} />
              <Line type="monotone" dataKey="temp" name="Live winding" stroke="#b3263a" strokeWidth={2} dot={false} isAnimationActive={false} />
              <Line type="monotone" dataKey="baseTemp" name="Twin winding" stroke="#7b899b" strokeWidth={1.6} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </section>
      </div>

      <div className="twin-lower">
        <section className="panel">
          <h3>Motors at t = {fmt(current.t, 1)} s</h3>
          <div className="motor-list">
            {current.motorThrustN.map((th, i) => {
              const health = current.motorHealth[i];
              const pct = Math.max(0, Math.min(100, (th / siteMax) * 100));
              const cls = health <= 0.01 ? 'is-lost' : health < 0.95 ? 'is-degraded' : '';
              return (
                <div className="motor" key={i}>
                  <div className="motor-top">
                    <span className="motor-name">M{i + 1}</span>
                    <span className="motor-value">{fmt(th, 1)} N</span>
                  </div>
                  <div className="motor-bar">
                    <span className={`motor-fill ${cls}`} style={{ width: `${pct}%` }} />
                  </div>
                  <span className="motor-note">
                    {health >= 0.999 ? 'healthy' : health <= 0.01 ? 'lost' : `${Math.round(health * 100)}% capability`}
                  </span>
                </div>
              );
            })}
          </div>
          <p className="small-note">Bar scale: site thrust per motor {fmt(siteMax, 1)} N (rated {fmt(product.maxThrustPerMotorN, 1)} N × density ratio {fmt(d.densityRatio, 2)}).</p>
        </section>
        <section className="panel event-panel">
          <h3>Autonomy event log</h3>
          <div className="event-list">
            {visibleEvents.length === 0 ? <p className="small-note">No events yet. Press Run.</p> : null}
            {visibleEvents.map((e, i) => (
              <div className={`event event-${e.kind}`} key={`${e.t}-${i}`}>
                <span className="event-time">{fmt(e.t, 2)} s</span>
                <span className="event-kind">{e.kind}</span>
                <span className="event-msg">{e.message}</span>
              </div>
            ))}
          </div>
          <p className="small-note">
            Digital-twin baseline events: {baseEvents.length}. Thresholds: 10% total / 12% per-motor thrust residual for 0.35 s, 20% SOC reserve, {tempLimit} °C winding limit, 3.25 V cell floor, 42° tilt.
          </p>
        </section>
      </div>

      {finished ? (
        <section className="panel result-panel">
          <div className="result-head">
            <h3>Run result — {outcomeLabel}</h3>
            <span className={`pill ${summary.missionCompleted ? 'pill-ok' : summary.landed ? 'pill-warn' : 'pill-fail'}`}>
              {summary.missionCompleted ? 'PASS' : summary.landed ? 'SAFE LANDING' : 'INCOMPLETE'}
            </span>
          </div>
          <div className="result-grid">
            <div><span>Fault detected</span><strong>{summary.detected ? `t = ${fmt(summary.detectionTimeS, 2)} s` : 'no'}</strong></div>
            <div><span>Reaction time from trigger</span><strong>{summary.reactionTimeS !== null ? `${fmt(summary.reactionTimeS, 2)} s` : '—'}</strong></div>
            <div><span>Autonomy response</span><strong>{summary.abortTriggered ? `ABORT at ${fmt(summary.abortTimeS, 2)} s` : summary.recovered ? `RECOVERY, settled after ${fmt(summary.recoverTimeS, 2)} s` : 'none'}</strong></div>
            <div><span>Touchdown</span><strong>{summary.landingTimeS !== null ? `t = ${fmt(summary.landingTimeS, 2)} s` : '—'}</strong></div>
            <div><span>Peak thrust residual</span><strong>{fmt(summary.maxResidualPct, 1)}% (per-motor {fmt(summary.maxMotorResidualPct, 0)}%)</strong></div>
            <div><span>Max altitude loss vs twin</span><strong>{fmt(summary.maxAltitudeLossM, 2)} m</strong></div>
            <div><span>Peak tilt</span><strong>{fmt(summary.maxTiltDeg, 1)}°</strong></div>
            <div><span>Peak winding temperature</span><strong>{fmt(summary.maxWindingTempC, 1)} °C</strong></div>
            <div><span>Minimum cell voltage</span><strong>{fmt(summary.minCellV, 2)} V</strong></div>
            <div><span>Minimum state of charge</span><strong>{fmt(summary.minSocPct, 1)}%</strong></div>
            <div><span>Peak descent rate</span><strong>{fmt(summary.maxDescentRateMs, 2)} m/s</strong></div>
            <div><span>Energy used</span><strong>{fmt(summary.energyUsedWh, 2)} Wh</strong></div>
          </div>
        </section>
      ) : null}
      <p className="small-note">
        Reduced-order model: point-mass vertical dynamics, momentum-theory power, first-order tilt and motor thermal lags. The baseline twin is the same mission with no fault, no gust, nominal ambient and a full pack.
      </p>
    </div>
  );
}
