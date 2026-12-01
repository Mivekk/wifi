import { std } from "../math"
import { SUBCARRIER_COUNT, type CsiFrame } from "../parse"
import type { Algorithm, AlgorithmInfo } from "./types"

// Przeniesienie detektora z RuView_Radar_Lite (github.com/x1958075990h-pixel/RuView_Radar_Lite, app.py),
// licencja MIT, Copyright (c) 2026 OLD MAN. Zmiany: TypeScript; amplitudy 52 użytecznych podnośnych zamiast
// 54 kolejnych pozycji bufora; poziom szumu z całej naszej kalibracji zamiast z pierwszych 50 wartości.
//
// Zmienność = średnia z 5 największych odchyleń standardowych podnośnych w ostatnich 20 ramkach (surowe jednostki
// amplitudy); próg = 1,5 × średnia zmienność w kalibracji + 3,0; ruch, gdy próg przekroczony 2 razy z rzędu.

const FRAMES = 20
const TOP = 5
const REQUIRED_STREAK = 2

export const RUVIEW_LITE: AlgorithmInfo = {
  id: "ruview-lite",
  name: "RuView Radar Lite",
  kind: "motion",
  source: "https://github.com/x1958075990h-pixel/RuView_Radar_Lite",
  license: "MIT",
  summary:
    "Średnia 5 największych odchyleń podnośnych w 20 ramkach; próg 1,5 × szum kalibracji + 3 (surowe jednostki), 2 trafienia z rzędu",
}

export class RuViewLite implements Algorithm {
  readonly info = RUVIEW_LITE
  private frames: Float32Array[] = []
  private volatility: number | null = null
  private threshold: number | null = null
  private calibration: { until: number; values: number[] } | null = null
  private streak = 0

  get calibrating() {
    return this.calibration !== null
  }

  get calibrated() {
    return this.threshold !== null
  }

  get score() {
    return this.threshold && this.volatility !== null
      ? this.volatility / this.threshold
      : null
  }

  get active() {
    return this.streak >= REQUIRED_STREAK
  }

  calibrate(now: number, durationMs: number) {
    this.calibration = { until: now + durationMs, values: [] }
    this.streak = 0
  }

  push(frame: CsiFrame, now: number) {
    this.frames.push(frame.amplitude)
    if (this.frames.length > FRAMES) this.frames.shift()
    if (this.frames.length < FRAMES) return
    const deviations = Array.from({ length: SUBCARRIER_COUNT }, (_, k) =>
      std(this.frames.map((f) => f[k]))
    ).sort((a, b) => b - a)
    this.volatility = deviations.slice(0, TOP).reduce((s, v) => s + v, 0) / TOP
    const cal = this.calibration
    if (cal) {
      cal.values.push(this.volatility)
      if (now >= cal.until && cal.values.length) {
        const noise = cal.values.reduce((s, v) => s + v, 0) / cal.values.length
        this.threshold = noise * 1.5 + 3.0
        this.calibration = null
      }
      return
    }
    if (this.threshold === null) return
    this.streak = this.volatility > this.threshold ? this.streak + 1 : 0
  }
}
