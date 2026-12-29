# Aetheron Engineering — Adaptive Test Environment & UAV Autonomy Suite

A standalone browser tool for early-stage UAV test planning. Enter a product specification and the tool derives the requirements, generates virtual stress tests, lays out a test-stand sensor kit with a Phase 2 budget, and runs a digital-twin mission with fault injection. Download the whole study as a Markdown R&D report.

## Capabilities

- **Product tab:** Enter airframe class (multirotor, fixed-wing or hybrid VTOL), propulsion type (electric, hybrid or gas), motor count, MTOW, payload, thrust per motor, propeller, battery, cruise speed, endurance target, wind, site temperature, site altitude and mission profile. The tab shows derived requirements and pass / watch / fail checks: thrust-to-weight at site density, actuator-disc hover or cruise power, endurance, peak pack current, disk loading, winding temperature against the insulation limit, tilt in rated wind, payload fraction and stall margin.
- **Scenario presets:** Survey quadcopter, cargo hexacopter, patrol fixed-wing and hybrid VTOL.
- **Virtual tests tab:** Eight generated scenarios per product — bench static thrust sweep, bench thermal soak, crosswind shear with a 1-cos gust, motor-out in cruise, partial thrust loss (40%), low-battery reserve abort, hot-and-high density altitude and cooling fault (thermal derate). Each card shows its parameters, stimulus profile and pass criteria and can open in the digital twin. A bench-validation card compares measured full-throttle thrust, current and steady winding temperature with the prediction.
- **Sensor rig tab:** Recommended load cell (1.5× peak thrust, next standard capacity), amplifier, thermocouples, per-motor current and RPM sensors, pack current and voltage, IMU, barometer, airspeed and tilt sensors where the airframe needs them, DAQ and logging, calibration masses and stand hardware. Also channel count, aggregate sample rate, mounting and calibration notes, and a Phase 2 budget with 12% contingency.
- **Digital twin tab:** Runs the mission twice — the actual vehicle and a fault-free digital-twin baseline — and overlays thrust, altitude, residual and winding temperature against the twin. Includes playback, scrub, live injection (motor-out, partial loss, cross gust, battery sag, cooling fault) and an autonomy monitor. The monitor rules: thrust residual above 10% total or 12% per motor for 0.35 s; winding temperature above the limit (115 °C electric, 125 °C hybrid, 200 °C gas); 20% state-of-charge reserve; 3.25 V cell floor; 42° tilt. Motor-out on fewer than six lift motors, or remaining thrust below 1.1 × weight, triggers ABORT (controlled landing). Otherwise the monitor reallocates to healthy motors. Fixed-wing motor-out triggers a glide abort.
- **Export:** Download a Markdown R&D report with inputs, derived requirements, test matrix and pass criteria, sensor channels, budget, twin run summary and event log, and bench validation.

## Run locally

Requires [Bun](https://bun.sh).

```bash
bun install
bun run dev        # http://127.0.0.1:5198/
bun run typecheck  # TypeScript check
bun run check      # engine sanity checks
bun run build      # production build into dist-testbed/
bun run preview    # preview the production build
```

## Deployment

Every push to `main` runs `.github/workflows/deploy.yml`. The workflow installs dependencies, runs the type check and engine checks, builds the tool, adds an `index.html` entry, and publishes `dist-testbed/` to GitHub Pages. GitHub Pages must be enabled for the repository (a private repository needs a plan that allows Pages; otherwise make the repository public or host the `dist-testbed/` folder on any static host). The build uses relative asset paths, so the same build works from any subfolder.

## Research basis

- Air density from the International Standard Atmosphere.
- Actuator-disc momentum theory with a figure of merit (electric 0.62, hybrid 0.55, gas 0.48).
- Motor efficiency 0.84, ESC efficiency 0.95, wing L/D 12, propeller efficiency 0.72, 80% usable pack energy.
- First-order motor thermal model (1.4 K/W, 55 J/K).
- Flat-plate drag-area wind tilt.
- Low-cost sensor classes (HX711, K-type thermocouple with MAX31855, INA226 / ACS758, tachometer, IMU, BMP390, MS4525DO, Teensy 4.1) with typical prototype prices.

Budget: Phase 1 software and hosting are $0 (static browser app; a free static host tier covers it, a custom domain is about $12/year and optional). Phase 2 hardware kit estimates per rig, including 12% contingency: survey quad about $466, cargo hexacopter about $563, patrol fixed-wing about $349, hybrid VTOL about $510. Prices are prototype estimates; confirm with suppliers.

## Model and limits

This is a reduced-order preliminary design aid. It uses an actuator-disc power model, a simple energy budget, a first-order thermal model and scripted faults. It does not replace a strain-gauge calibrated thrust stand, flight-controller hardware-in-the-loop testing or flight test. The bench-validation card accepts measured data, but no real-motor bench data is included. Verify all results against supplier datasheets and physical tests before design release.

## Project structure

```text
testbed.html                  Entry page
src/testbed/App.tsx           Interface: product inputs, tests, sensor rig, export
src/testbed/Twin.tsx          Digital-twin dashboard with playback and fault injection
src/testbed/requirements.ts   Presets, ISA density, power and requirement derivation
src/testbed/scenarios.ts      Virtual test matrix, sensor layout, budget, bench prediction
src/testbed/sim.ts            Mission and digital-twin simulation, autonomy rules
src/testbed/export.ts         Markdown R&D report builder
src/testbed/types.ts          Types, labels and constants
src/testbed/ui.tsx            Shared UI helpers
src/testbed/testbed.css       Styles
src/testbed/aetheron-logo.svg Brand logo
public/aetheron-mark.svg      Favicon mark
scripts/testbed-check.ts      Engine sanity checks
vite.config.ts                Standalone Vite build
```
