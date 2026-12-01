import { median } from "../math"
import type { CsiFrame } from "../parse"

// Wspólny interfejs algorytmów wykrywania ruchu i obecności, uruchamianych równolegle na tych samych ramkach
// offline w scripts/compare.ts (dashboard ich nie używa; wersja z wynikami na żywo: gałąź algorytmy-3-plytki). Każdy algorytm kalibruje się sam
// na pustej strefie i podaje wynik względem własnego progu (1 = próg), więc wyniki różnych cech da się porównać.
// Implementacje są nasze; pole `source` wskazuje, skąd pochodzi pomysł (projekt open source albo publikacja).

export type AlgorithmKind = "motion" | "presence"

export type AlgorithmInfo = {
  id: string
  /** nazwa w UI */
  name: string
  kind: AlgorithmKind
  /** skąd pochodzi pomysł: link do projektu albo publikacji */
  source: string
  /** licencja oryginału (implementacja zawsze nasza, MIT) */
  license: string
  /** jednym zdaniem: co liczy */
  summary: string
}

export interface Algorithm {
  readonly info: AlgorithmInfo
  /** kalibracja pustej strefy; poprzedni próg obowiązuje, dopóki nowy nie jest gotowy */
  calibrate(now: number, durationMs: number): void
  push(frame: CsiFrame, now: number): void
  readonly calibrating: boolean
  readonly calibrated: boolean
  /** cecha / próg (1 = próg); null przed pierwszą kalibracją */
  readonly score: number | null
  /** ruch wykryty albo obecność, według reguły decyzji algorytmu */
  readonly active: boolean
}

/**
 * Próg z wartości cechy zebranych w kalibracji: max(mediana + k·MAD, floor·mediana, min).
 * Ta sama reguła co w naszym detektorze ruchu, żeby różnice wyników wynikały z cechy, a nie z progu.
 */
export function robustThreshold(
  values: number[],
  {
    k = 8,
    floor = 1.5,
    min = 1e-6,
  }: { k?: number; floor?: number; min?: number } = {}
) {
  const med = median(values)
  const mad = median(values.map((v) => Math.abs(v - med)))
  return Math.max(med + k * mad, floor * med, min)
}

/** Alarm z histerezą: włącza się po `enter` kolejnych wynikach > 1, gaśnie po `exit` kolejnych < `exitRatio`. */
export class Hysteresis {
  active = false
  private above = 0
  private below = 0

  constructor(
    private readonly enter: number,
    private readonly exit: number,
    private readonly exitRatio = 0.8
  ) {}

  update(score: number) {
    if (score > 1) {
      this.below = 0
      if (++this.above >= this.enter) this.active = true
    } else {
      this.above = 0
      this.below = score < this.exitRatio ? this.below + 1 : 0
      if (this.below >= this.exit) this.active = false
    }
  }

  reset() {
    this.active = false
    this.above = 0
    this.below = 0
  }
}

/**
 * Szkielet algorytmu o jednej cesze liczonej co `stepFrames` ramek: zbiera wartości w kalibracji, wyznacza próg
 * `threshold(values)` i prowadzi histerezę. Podklasa dostarcza `feature(frame, now)`: wartość albo null (za mało danych).
 */
export abstract class FeatureAlgorithm implements Algorithm {
  abstract readonly info: AlgorithmInfo
  value: number | null = null
  threshold: number | null = null
  protected readonly decision: Hysteresis
  private calibration: {
    until: number
    durationMs: number
    values: number[]
  } | null = null
  private lastNow: number | null = null

  constructor(
    enter: number,
    exit: number,
    /** przerwa w ramkach (ms), po której historia cechy jest zerowana */
    private readonly gapMs = 3000
  ) {
    this.decision = new Hysteresis(enter, exit)
  }

  get calibrating() {
    return this.calibration !== null
  }

  get calibrated() {
    return this.threshold !== null
  }

  get score() {
    return this.threshold && this.value !== null
      ? this.scoreOf(this.value, this.threshold)
      : null
  }

  /** wynik względem progu: domyślnie iloraz (cecha ≥ 0, tło ≈ 0) */
  protected scoreOf(value: number, threshold: number) {
    return value / threshold
  }

  get active() {
    return this.decision.active
  }

  calibrate(now: number, durationMs: number) {
    this.reset()
    this.calibration = { until: now + durationMs, durationMs, values: [] }
    this.decision.reset()
  }

  push(frame: CsiFrame, now: number) {
    if (this.lastNow !== null && now - this.lastNow > this.gapMs) {
      this.reset()
      this.decision.reset()
      // kalibracja przerwana przerwą w danych zaczyna się od nowa (jak w detektorze ruchu)
      if (this.calibration) this.calibrate(now, this.calibration.durationMs)
    }
    this.lastNow = now
    const v = this.feature(frame, now)
    if (v === null) return
    this.value = v
    const cal = this.calibration
    if (cal) {
      cal.values.push(v)
      if (now >= cal.until && cal.values.length >= 5) {
        this.threshold = this.thresholdFrom(cal.values)
        this.calibration = null
      }
      return
    }
    const score = this.score
    if (score !== null) this.decision.update(score)
  }

  /** wartość cechy po tej ramce albo null, gdy nie ma nowej wartości */
  protected abstract feature(frame: CsiFrame, now: number): number | null
  /** czyści historię cechy (nowa kalibracja, przerwa w danych) */
  protected abstract reset(): void

  protected thresholdFrom(values: number[]) {
    return robustThreshold(values)
  }
}
