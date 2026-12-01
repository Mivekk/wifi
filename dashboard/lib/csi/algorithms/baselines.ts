import { median, std } from "../math"
import { SUBCARRIER_COUNT, type CsiFrame } from "../parse"
import { FeatureAlgorithm, type AlgorithmInfo } from "./types"

// Proste algorytmy znane z literatury, jako punkty odniesienia dla naszych detektorów.
// Okno 2 s (domyślnie 100 ramek przy 50 pkt/s), wynik co 100 ms (5 ramek), decyzja jak w naszym detektorze ruchu
// (włączenie po 2 wynikach ponad progiem, zgaszenie po 40 poniżej 0,8 progu).

const WINDOW = 100
const STEP = 5

export const RSSI_STD: AlgorithmInfo = {
  id: "rssi-std",
  name: "Odchylenie RSSI",
  kind: "motion",
  source:
    "klasyczna metoda RSSI (np. Youssef i in., Challenges: device-free passive localization, MobiCom 2007)",
  license: "publikacja (bez kodu)",
  summary: "Odchylenie standardowe RSSI ramek w oknie 2 s",
}

export class RssiStd extends FeatureAlgorithm {
  readonly info = RSSI_STD
  private rssi: number[] = []
  private count = 0

  /** `window` i `step` w ramkach (inne niż domyślne przy odtwarzaniu z mniejszą liczbą ramek na sekundę) */
  constructor(
    private readonly window = WINDOW,
    private readonly step = STEP
  ) {
    super(2, 40)
  }

  protected feature(frame: CsiFrame) {
    this.rssi.push(frame.rssi)
    if (this.rssi.length > this.window) this.rssi.shift()
    if (++this.count % this.step || this.rssi.length < this.window) return null
    return std(this.rssi)
  }

  protected reset() {
    this.rssi = []
    this.count = 0
  }

  // RSSI ma rozdzielczość 1 dB: w ciszy odchylenie bywa ~0, więc próg nie niższy niż 0,5 dB.
  protected thresholdFrom(values: number[]) {
    return Math.max(super.thresholdFrom(values), 0.5)
  }
}

export const WIDETECT: AlgorithmInfo = {
  id: "widetect-acf",
  name: "WiDetect (autokorelacja)",
  kind: "motion",
  source:
    "Zhang i in., WiDetect: Robust Motion Detection with a Statistical Electromagnetic Model, ACM IMWUT 3(3), 2019",
  license: "publikacja (bez kodu)",
  summary:
    "Średnia po podnośnych autokorelacji mocy CSI przy opóźnieniu jednej ramki: szum jest biały (≈0), ruch skorelowany w czasie",
}

/**
 * Statystyka ruchu WiDetect: ρ̂(1) = Σ (g_t − ḡ)(g_{t+1} − ḡ) / Σ (g_t − ḡ)² dla mocy g = |H|² na każdej podnośnej,
 * średnio po podnośnych. Moc liczymy z amplitudy podzielonej przez średnią ramki (ESP32 zmienia wzmocnienie AGC
 * między ramkami; oryginał zakłada stałe wzmocnienie). Nie zależy od poziomu szumu ani mocy sygnału,
 * więc próg z kalibracji powinien słabo zależeć od ustawienia płytek.
 */
export class WiDetect extends FeatureAlgorithm {
  readonly info = WIDETECT
  private power: Float64Array[] = []
  private count = 0

  constructor(
    private readonly window = WINDOW,
    private readonly step = STEP
  ) {
    super(2, 40)
  }

  protected feature(frame: CsiFrame) {
    let mean = 0
    for (const a of frame.amplitude) mean += a / SUBCARRIER_COUNT
    this.power.push(
      Float64Array.from(frame.amplitude, (a) => (a / (mean || 1)) ** 2)
    )
    if (this.power.length > this.window) this.power.shift()
    if (++this.count % this.step || this.power.length < this.window) return null
    let sum = 0
    for (let k = 0; k < SUBCARRIER_COUNT; k++) {
      let m = 0
      for (const p of this.power) m += p[k] / this.power.length
      let num = 0
      let den = 0
      for (let t = 0; t < this.power.length; t++) {
        const d = this.power[t][k] - m
        den += d * d
        if (t + 1 < this.power.length) num += d * (this.power[t + 1][k] - m)
      }
      sum += den > 0 ? num / den : 0
    }
    return sum / SUBCARRIER_COUNT
  }

  protected reset() {
    this.power = []
    this.count = 0
  }

  /** mediana statystyki w kalibracji (tło pustej strefy) */
  private background = 0

  // Statystyka jest ograniczona (≤ 1) i w hali tło nie jest zerem, więc zamiast mnożnika mediany:
  // margines ponad tło, z sufitem poniżej 1.
  protected thresholdFrom(values: number[]) {
    const med = median(values)
    const mad = median(values.map((v) => Math.abs(v - med)))
    this.background = med
    return Math.min(Math.max(med + 8 * mad, med + 0.05), 0.95)
  }

  // Wynik jako część drogi od tła do progu (0 = tło, 1 = próg), żeby gaszenie przy 0,8 działało przy wysokim tle.
  protected scoreOf(value: number, threshold: number) {
    return (value - this.background) / (threshold - this.background)
  }
}
