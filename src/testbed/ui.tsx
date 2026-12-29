import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Minus } from 'lucide-react';
import type { AutonomyState, Severity, Status } from './types';

export const fmt = (value: number | null | undefined, digits = 1): string => {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
};

export function StatusIcon({ status, size = 15 }: { status: Status; size?: number }): ReactNode {
  if (status === 'ok') return <CheckCircle2 size={size} className="st-ok" aria-label="Pass" />;
  if (status === 'warn') return <AlertTriangle size={size} className="st-warn" aria-label="Watch" />;
  if (status === 'fail') return <AlertTriangle size={size} className="st-fail" aria-label="Fail" />;
  return <Minus size={size} className="st-na" aria-label="Not applicable" />;
}

const STATUS_TEXT: Record<Status, string> = { ok: 'PASS', warn: 'WATCH', fail: 'FAIL', na: 'N/A' };

export function StatusPill({ status }: { status: Status }): ReactNode {
  return <span className={`pill pill-${status}`}>{STATUS_TEXT[status]}</span>;
}

const SEVERITY_TEXT: Record<Severity, string> = { nominal: 'Nominal', elevated: 'Elevated', extreme: 'Extreme' };

export function SeverityPill({ severity }: { severity: Severity }): ReactNode {
  return <span className={`pill sev-${severity}`}>{SEVERITY_TEXT[severity]}</span>;
}

const STATE_CLASS: Record<AutonomyState, string> = {
  NOMINAL: 'state-nominal',
  RECOVERY: 'state-recovery',
  ABORT: 'state-abort',
  LANDED: 'state-landed',
};

export function StateBadge({ state }: { state: AutonomyState }): ReactNode {
  return <span className={`state-badge ${STATE_CLASS[state]}`}>{state}</span>;
}

export function NumberField({
  label,
  unit,
  value,
  onChange,
  min,
  max,
  step = 1,
  hint,
}: {
  label: string;
  unit?: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  hint?: string;
}): ReactNode {
  const [draft, setDraft] = useState(String(value));
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setDraft(String(Math.round(value * 10000) / 10000));
  }, [value]);

  const commit = (text: string) => {
    setDraft(text);
    const parsed = Number.parseFloat(text);
    if (!Number.isFinite(parsed)) return;
    let next = parsed;
    if (min !== undefined) next = Math.max(min, next);
    if (max !== undefined) next = Math.min(max, next);
    onChange(next);
  };

  return (
    <label className="field">
      <span className="field-label">
        {label}
        {unit ? <em>{unit}</em> : null}
      </span>
      <input
        className="field-input"
        type="number"
        inputMode="decimal"
        value={draft}
        step={step}
        min={min}
        max={max}
        onFocus={() => {
          focused.current = true;
        }}
        onBlur={() => {
          focused.current = false;
          const parsed = Number.parseFloat(draft);
          if (!Number.isFinite(parsed)) setDraft(String(value));
        }}
        onChange={(e) => commit(e.target.value)}
      />
      {hint ? <span className="field-hint">{hint}</span> : null}
    </label>
  );
}

export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}): ReactNode {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <select className="field-input" value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function TextField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}): ReactNode {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input className="field-input" type="text" value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

export function Sparkline({
  points,
  unit,
  color = '#246bce',
}: {
  points: { t: number; value: number }[];
  unit: string;
  color?: string;
}): ReactNode {
  if (points.length < 2) return null;
  const w = 300;
  const h = 64;
  const pad = 5;
  const xs = points.map((p) => p.t);
  const ys = points.map((p) => p.value);
  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs, xMin + 0.001);
  const yMin = Math.min(...ys);
  const yMax = Math.max(...ys, yMin + 0.001);
  const px = (x: number) => pad + ((x - xMin) / (xMax - xMin)) * (w - 2 * pad);
  const py = (y: number) => h - pad - ((y - yMin) / (yMax - yMin)) * (h - 2 * pad);
  const line = points.map((p) => `${px(p.t).toFixed(1)},${py(p.value).toFixed(1)}`).join(' ');
  const area = `${pad},${h - pad} ${line} ${w - pad},${h - pad}`;
  return (
    <div className="spark">
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={`Stimulus profile in ${unit}`}>
        <polygon points={area} fill={color} opacity={0.09} />
        <polyline points={line} fill="none" stroke={color} strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" />
      </svg>
      <div className="spark-scale">
        <span>{fmt(yMax, yMax >= 100 ? 0 : 1)}{unit ? ` ${unit}` : ''}</span>
        <span>{fmt(yMin, yMin >= 100 ? 0 : 1)}{unit ? ` ${unit}` : ''}</span>
      </div>
    </div>
  );
}
