import { CONFIDENCE_RADIUS, fromLog, massNear, peakCell } from "./localize"
import { GRID } from "./zone"

// Śledzenie pozycji w czasie: filtr bayesowski na siatce mapy (GRID × GRID).
// Każdy krok (blok ramek, ~0,1 s) to przewidywanie i aktualizacja:
// - przewidywanie: człowiek przesuwa się o niewiele (rozmycie gaussowskie), a z małym prawdopodobieństwem
//   „skacze” w dowolne miejsce (to pozwala wyjść z błędnego miejsca, gdy dowody mówią co innego),
// - aktualizacja: wiarygodność z bieżącego okna profilu (localize.ts) do potęgi β. Okna 3 s przesuwają się co 0,1 s,
//   więc kolejne prawie się pokrywają: przy β = 1 to samo okno liczyłoby się 30 razy. β = krok / okno (1/30)
//   okazało się za wolne (nagranie: błąd 0,34–0,41), więc β = 1/10: dowody z okna liczą się ~3 razy.
// Bez filtra szczyt rozkładu z każdego okna osobno przeskakiwał między odległymi miejscami o podobnym odcisku.
// Wyświetlany punkt idzie za szczytem w pobliżu poprzedniego miejsca, a do odległego szczytu przeskakuje dopiero,
// gdy ten ma `switchRatio` razy więcej masy (rozkład bywa dwugarbny: jedno łącze myli miejsca lustrzane).

export type TrackerOptions = {
  /** odchylenie przesunięcia na krok, w komórkach siatki */
  stepCells: number
  /** prawdopodobieństwo skoku w dowolne miejsce na krok */
  jump: number
  /** waga wiarygodności jednego okna na krok */
  beta: number
  /** odległy szczyt musi mieć tyle razy więcej masy niż okolica bieżącego punktu, żeby punkt tam przeskoczył */
  switchRatio: number
}

/**
 * Ustawienia z nagrania z etykietami (docs/experiments.md, 2026-12-02): krok 2 komórki na 0,1 s (~0,25 mapy/s,
 * czyli zwykły chód przy łączu 3–5 m), skok 1% na krok, β = 1/10, przeskok punktu przy 2× większej masie.
 * Przy staniu 0 przeskoków/min (bez filtra 8,6), średni błąd 0,29 długości łącza (0,33), koniec łącza dobrze
 * w 81% okien (62%).
 */
export const TRACKING: TrackerOptions = {
  stepCells: 2,
  jump: 0.01,
  beta: 1 / 10,
  switchRatio: 2,
}

export class PositionTracker {
  private belief: Float64Array | null = null
  private shown: { x: number; y: number } | null = null

  constructor(readonly options: TrackerOptions) {}

  reset() {
    this.belief = null
    this.shown = null
  }

  /** Krok filtra: rozkład pozycji po uwzględnieniu bieżącego okna i wyświetlany punkt. */
  update(logLik: Float64Array) {
    const n = GRID * GRID
    const { stepCells, jump, beta, switchRatio } = this.options
    const prior = this.belief
      ? blur(this.belief, stepCells).map((p) => (1 - jump) * p + jump / n)
      : new Float64Array(n).fill(1 / n)
    const probs = fromLog(prior.map((p, i) => Math.log(p) + beta * logLik[i]))
    this.belief = probs
    const peak = peakCell(probs)
    const prev = this.shown
    if (
      !prev ||
      Math.hypot(peak.x - prev.x, peak.y - prev.y) <= CONFIDENCE_RADIUS
    ) {
      this.shown = peak
    } else {
      const local = peakCell(probs, prev, CONFIDENCE_RADIUS)
      this.shown =
        massNear(probs, peak) > switchRatio * massNear(probs, local)
          ? peak
          : local
    }
    return { probs, point: this.shown }
  }
}

/** Rozmycie gaussowskie z zachowaniem masy: każda komórka rozdziela masę tylko na komórki siatki. */
function blur(p: Float64Array, sigma: number) {
  if (sigma <= 0) return Float64Array.from(p)
  const r = Math.ceil(3 * sigma)
  const k = Array.from({ length: 2 * r + 1 }, (_, i) =>
    Math.exp(-((i - r) ** 2) / (2 * sigma * sigma))
  )
  const pass = (src: Float64Array, horizontal: boolean) => {
    const out = new Float64Array(src.length)
    const at = (a: number, b: number) =>
      horizontal ? a * GRID + b : b * GRID + a
    for (let a = 0; a < GRID; a++)
      for (let b = 0; b < GRID; b++) {
        const v = src[at(a, b)]
        if (!v) continue
        let z = 0
        for (let d = -r; d <= r; d++)
          if (b + d >= 0 && b + d < GRID) z += k[d + r]
        for (let d = -r; d <= r; d++) {
          const c = b + d
          if (c >= 0 && c < GRID) out[at(a, c)] += (v * k[d + r]) / z
        }
      }
    return out
  }
  return pass(pass(p, true), false)
}
