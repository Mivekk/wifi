import { median, normalize } from "./math"
import { frameType, SUBCARRIER_COUNT, type CsiFrame } from "./parse"

// „Tempo zmian” CSI: widmo zmian amplitudy w czasie. Czysta logika bez I/O, jak detector.ts i presence.ts:
// ten sam kod działa na żywo (engine.ts) i przy odtwarzaniu nagrań (scripts/activity.ts).
//
// Fizyka (model „CSI-prędkość” z CARM: Wang i in., MobiCom 2015): ścieżka odbita od ruchomego obiektu dodaje
// do kanału składnik o fazie 2π·d(t)/λ, więc amplituda podnośnych oscyluje z częstotliwością f = v/λ, gdzie v to
// prędkość zmiany długości tej ścieżki. Na kanale 13 (λ = 12,1 cm) chód daje energię do ~8–12 Hz (v do ~1 m/s),
// kołysanie stojącej osoby < 1 Hz, a wentylator wąską linię o stałej częstotliwości (i jej harmoniczne).
//
// Potok:
// 1. ramka: amplituda / średnia ramki (jak w detector.ts) minus średni profil swojego typu ramki,
// 2. równa siatka czasu `rate` próbek/s w czasie z zegara ESP32 (local_timestamp): ramki przychodzą z rozrzutem
//    ±5–10 ms i z lukami, a przez port szeregowy paczkami, a FFT wymaga równych odstępów. Próbka siatki to
//    najbliższa w czasie ramka: przy interpolacji liniowej szum w paśmie 15–22,5 Hz był o 1/3 niższy niż
//    w paśmie ruchu, więc odejmowanie szumu (pkt 3) nie działało; przy najbliższej ramce widmo białego szumu
//    jest płaskie (0,94–1,02 jego poziomu we wszystkich pasmach, pomiar na czasach ramek z nagrania).
//    Tylko lukę dłuższą niż 2 okresy siatki (zgubione ramki) wypełniamy interpolacją, żeby nie robić schodków,
//    a luka dłuższa niż `maxGapMs` zaczyna siatkę od nowa,
// 3. co `hopMs` widmo mocy okna `windowMs` (okno Hanna) `components` składowych głównych zmian podnośnych
//    (PCA, jak w CARM i detector.ts: ruch zmienia podnośne w skorelowany sposób, a biały szum nie):
//    - energia ruchu w paśmie `motionBand` minus biały szum, którego poziom bierzemy z pasma `noiseBand`
//      (powyżej ruchu człowieka). Poziom szumu w hali zmienia się nawet 2× między kalibracjami; z PCA
//      i odejmowaniem szumu 3× głośniejszy kanał nie daje fałszywego ruchu (bez nich: 15–21% okien),
//    - tempo: częstotliwość, poniżej której leży `speedQuantile` nadwyżki energii nad szumem, i odpowiadająca
//      jej prędkość zmiany ścieżki (f · λ),
// 4. co `lineHopMs` widmo dłuższego okna `lineWindowMs` (rozdzielczość ~0,25 Hz, suma widm podnośnych, bez PCA,
//    żeby linia nie zależała od wyboru składowych), uśredniane wykładniczo. Linia widma
//    `lineProminence`× ponad sąsiedztwo, która trwa ≥ `lineStableMs` przy tej samej częstotliwości (bardzo wyrazista:
//    ≥ `lineStrongMs`), to źródło okresowe (wentylator, firanka na wietrze). Człowiek nie utrzymuje jednej
//    częstotliwości tak długo i tak wąsko: kroki dawały w nagraniu linię ~1,7 Hz najwyżej ~5× ponad tłem.
//    Energię linii zastępujemy tłem z sąsiednich częstotliwości: zostaje „reszta”, czyli ruch nieokresowy,
// 5. próg z kalibracji pustej strefy jak w detector.ts: max(mediana + k·MAD, floor·mediana) energii ruchu;
//    wynik = energia / próg, a klasa (bezruch / ruch / źródło okresowe) z histerezą.

export type ActivityKind = "still" | "slow" | "fast" | "periodic"

export type ActivityOptions = {
  /** liczba próbek na sekundę siatki czasu (nominalna liczba ramek nadajnika na sekundę) */
  rate: number
  /** okno widma ruchu i krok, co który je liczymy */
  windowMs: number
  hopMs: number
  /**
   * widmo ruchu z tylu składowych głównych (PCA) zmian podnośnych w oknie (0 = suma widm wszystkich podnośnych).
   * Ruch zmienia podnośne w skorelowany sposób, a biały szum nie, więc PCA zbiera sygnał z całego pasma,
   * a szumu bierze tylko k/51 (jak w CARM i w detector.ts)
   */
  components: number
  /** pasmo energii ruchu i pasmo szumu [Hz]; górne granice obcinane do 0,9 częstotliwości Nyquista */
  motionBand: [number, number]
  noiseBand: [number, number]
  /**
   * jak liczyć wartość porównywaną z progiem: "excess" = energia ruchu minus szum z pasma szumu,
   * "raw" = sama energia ruchu (jak detektor ruchu), "ratio" = energia ruchu / energia szumu
   */
  measure: "excess" | "raw" | "ratio"
  /** próg = max(mediana + k·MAD, floor·mediana) wartości z kalibracji (jak w detector.ts) */
  thresholdMad: number
  thresholdFloor: number
  /** ruch włącza się po `enterHops` krokach ≥ 1, gaśnie po `exitMs` poniżej `exitScore` */
  enterHops: number
  exitMs: number
  exitScore: number
  /** tempo = częstotliwość, poniżej której leży ten ułamek nadwyżki energii nad szum */
  speedQuantile: number
  /** ruch „szybki” (np. chód), gdy tempo ≥ tyle Hz; wolniejszy to „powolny” (kołysanie, powolny gest) */
  fastHz: number
  /** wykrywanie linii (źródeł okresowych) */
  lineWindowMs: number
  lineHopMs: number
  /** stała czasowa uśredniania widm linii */
  lineAverageMs: number
  lineBand: [number, number]
  lineProminence: number
  /** linia musi trwać tyle czasu przy częstotliwości zmieniającej się o ≤ `lineToleranceHz` */
  lineStableMs: number
  lineToleranceHz: number
  /**
   * linia co najmniej tak wyrazista wystarczy po `lineStrongMs`: szczyty z ruchu człowieka dochodziły do 10×,
   * a syntetyczny wentylator, przy którym detektor ruchu alarmuje, daje 34–106× (pomiar 2026-12-02)
   */
  lineStrongProminence: number
  lineStrongMs: number
  /** średnia typu ramki z ostatnich ~tylu ms (jak typeMeanFrames w detector.ts) */
  typeMeanMs: number
  /** przerwa w ramkach, po której zerujemy historię, i najdłuższa luka w ramkach, którą jeszcze wypełniamy */
  historyGapMs: number
  maxGapMs: number
  /** widmo do podglądu (spektrogram w UI): do tylu Hz, w przedziałach po tyle Hz */
  previewMaxHz: number
  previewStepHz: number
}

export const DEFAULT_ACTIVITY_OPTIONS: ActivityOptions = {
  rate: 50,
  // Okno 3 s: w rundzie 1 nagrania z etykietami najlepsza trafność (78% wobec 73% przy 2 s) przy 0% ruchu
  // w pustej strefie i opóźnieniu +0,2 s względem detektora ruchu; 4 s dawało tyle samo, ale +0,5 s.
  windowMs: 3000,
  hopMs: 250,
  components: 3,
  motionBand: [0.3, 10],
  noiseBand: [15, 100],
  measure: "excess",
  thresholdMad: 8,
  thresholdFloor: 1.5,
  enterHops: 2,
  exitMs: 2000,
  exitScore: 0.8,
  speedQuantile: 0.8,
  fastHz: 2,
  lineWindowMs: 4000,
  lineHopMs: 500,
  lineAverageMs: 3000,
  lineBand: [0.7, 40],
  lineProminence: 6,
  lineStableMs: 5000,
  lineToleranceHz: 0.3,
  lineStrongProminence: 20,
  lineStrongMs: 2000,
  typeMeanMs: 10_000,
  historyGapMs: 3000,
  maxGapMs: 250,
  previewMaxHz: 20,
  previewStepHz: 0.5,
}

/** Prędkość światła i długość fali kanału 2,4 GHz (kanał n: 2407 + 5n MHz, kanał 14: 2484 MHz). */
const C = 299_792_458
export function wavelength(channel: number) {
  const mhz = channel === 14 ? 2484 : 2407 + 5 * channel
  return C / (mhz * 1e6)
}

/** Podnośna +1 w firmware HT20 jest średnią sąsiadów (parse.ts), więc nie wnosi nowej informacji. */
const SKIP_SUBCARRIER = 26
const SUBCARRIERS = Array.from(
  { length: SUBCARRIER_COUNT },
  (_, k) => k
).filter((k) => k !== SKIP_SUBCARRIER)

export type ActivityLine = {
  /** częstotliwość linii [Hz] i ile razy jest ponad sąsiedztwem */
  hz: number
  prominence: number
  /** od ilu sekund linia stoi w tej samej częstotliwości */
  stableS: number
}

export type ActivityFeatures = {
  /** koniec okna w czasie zegara ESP32 [ms] i czas `now` ramki, która je zamknęła */
  t: number
  at: number
  /** energia ruchu (wg `measure`) i ta sama bez linii okresowych */
  value: number
  residual: number
  /** energia w paśmie ruchu i szumu (do diagnostyki) */
  motionEnergy: number
  noiseEnergy: number
  /** tempo zmian [Hz] (null, gdy brak nadwyżki nad szum) */
  speedHz: number | null
  /** najsilniejsza stabilna linia (null = brak) */
  line: ActivityLine | null
}

/** Stan analizatora w paczce dla UI (Tick.activity). */
export type ActivitySnapshot = {
  /** null = brak kalibracji */
  kind: ActivityKind | null
  /** energia ruchu / próg i to samo bez linii okresowych */
  score: number | null
  residual: number | null
  /** tempo zmian [Hz] i odpowiadająca mu prędkość zmiany długości ścieżki [m/s] */
  speedHz: number | null
  speedMs: number | null
  /** najsilniejsza stabilna linia widma (źródło okresowe), także gdy jest za słaba na alarm */
  line: ActivityLine | null
  /** najnowsza kolumna spektrogramu: dB względem kalibracji w przedziałach `previewStepHz` od 0 Hz */
  preview: number[] | null
  previewSeq: number
  previewStepHz: number
}

export class ActivityAnalyzer {
  readonly options: ActivityOptions
  /** wynik ruchu (energia / próg) i to samo bez linii okresowych; null przed kalibracją */
  score: number | null = null
  residualScore: number | null = null
  /** stan z histerezą: null = bezruch albo brak kalibracji */
  active = false
  kind: ActivityKind | null = null
  features: ActivityFeatures | null = null
  threshold: number | null = null
  /** licznik nowych kolumn widma do podglądu */
  previewSeq = 0
  preview: number[] | null = null
  /** najwyższa wyrazistość szczytu w ostatnim widmie linii (diagnostyka, także linie jeszcze niestabilne) */
  peakProminence = 0

  private readonly dt: number
  private readonly n: number
  private readonly nfft: number
  private readonly lineN: number
  private readonly lineNfft: number
  private readonly hann: Float64Array
  private readonly hannPower: number
  private readonly lineHann: Float64Array
  private readonly lineHannPower: number
  private readonly capacity: number

  /** siatka czasu: pierścień próbek (odchyłek profilu) */
  private ring: Float32Array[]
  private ringStart = 0
  private ringLength = 0
  private gridT: number | null = null
  private sinceHop = 0
  private sinceLine = 0
  private prev: { t: number; x: Float32Array } | null = null
  private lastFrameAt: number | null = null
  private lastNow = 0
  /** sklejanie zegara ESP32 (µs, przekręca się co 2^32) */
  private lastEsp: number | null = null
  private espOffset = 0
  private typeMeans = new Map<string, { mean: Float64Array; n: number }>()
  private typeMeanSamples: number

  /** wektory własne z poprzedniego okna: kilka iteracji wystarcza, bo okno przesuwa się o krok */
  private eigenvectors: Float64Array[] = []
  private linePsd: Float64Array | null = null
  /** śledzone linie: częstotliwość i od kiedy stoi */
  private tracks: { hz: number; since: number; seen: number; prom: number }[] =
    []
  private stableLines: ActivityLine[] = []
  private above = 0
  private belowMs = 0
  private recentKinds: ActivityKind[] = []
  private calibration: {
    until: number
    durationMs: number
    values: number[]
    psd: Float64Array
    windows: number
  } | null = null
  /** średnie widmo z kalibracji (poziom odniesienia podglądu) */
  private calibrationPsd: Float64Array | null = null

  constructor(options: Partial<ActivityOptions> = {}) {
    this.options = { ...DEFAULT_ACTIVITY_OPTIONS, ...options }
    const { rate, windowMs, lineWindowMs } = this.options
    this.dt = 1000 / rate
    this.n = Math.round((windowMs * rate) / 1000)
    this.nfft = nextPow2(this.n)
    this.lineN = Math.round((lineWindowMs * rate) / 1000)
    this.lineNfft = nextPow2(this.lineN)
    this.hann = hannWindow(this.n)
    this.hannPower = this.hann.reduce((s, v) => s + v * v, 0)
    this.lineHann = hannWindow(this.lineN)
    this.lineHannPower = this.lineHann.reduce((s, v) => s + v * v, 0)
    this.capacity = Math.max(this.n, this.lineN)
    this.ring = Array.from(
      { length: this.capacity },
      () => new Float32Array(SUBCARRIER_COUNT)
    )
    this.typeMeanSamples = Math.max(
      1,
      Math.round((this.options.typeMeanMs * rate) / 1000)
    )
  }

  get calibrating() {
    return this.calibration !== null
  }

  get calibrated() {
    return this.threshold !== null
  }

  /** rozdzielczość widma ruchu [Hz] */
  get binHz() {
    return this.options.rate / this.nfft
  }

  calibrate(now: number, durationMs: number) {
    this.resetHistory()
    this.calibration = {
      until: now + durationMs,
      durationMs,
      values: [],
      psd: new Float64Array(this.nfft / 2 + 1),
      windows: 0,
    }
    this.active = false
    this.kind = null
  }

  push(frame: CsiFrame, now: number) {
    if (
      this.lastFrameAt !== null &&
      now - this.lastFrameAt > this.options.historyGapMs
    ) {
      this.resetHistory()
      // Kalibracja przerwana przerwą w danych zaczyna się od nowa (jak w detector.ts).
      if (this.calibration) this.calibrate(now, this.calibration.durationMs)
    }
    this.lastFrameAt = now
    this.lastNow = now
    const x = this.deviation(frame)
    const t = this.espMs(frame.localTimestamp)
    const prev = this.prev
    this.prev = { t, x }
    if (!prev || t - prev.t > this.options.maxGapMs || t < prev.t) {
      // Pierwsza ramka, za długa luka albo restart odbiornika: siatka zaczyna się od nowa w tej ramce.
      if (prev) this.resetGrid()
      this.gridT = t
      this.append(x, t)
      return
    }
    // Próbki siatki z przedziału (poprzednia ramka, ta ramka]: bliższa w czasie z dwóch ramek,
    // a przy zgubionych ramkach (luka > 2 okresy siatki) interpolacja liniowa zamiast schodka.
    const interpolate = t - prev.t > 2 * this.dt
    while (this.gridT! + this.dt <= t) {
      const g = this.gridT! + this.dt
      const slot = this.nextSlot()
      if (interpolate) {
        const w = (g - prev.t) / (t - prev.t)
        for (let k = 0; k < SUBCARRIER_COUNT; k++)
          slot[k] = prev.x[k] + (x[k] - prev.x[k]) * w
      } else slot.set(g - prev.t < t - g ? prev.x : x)
      this.gridT = g
      this.advance(g)
    }
  }

  /** Czas z zegara ESP32 w ms; przekręcenie licznika 2^32 µs sklejamy, restart odbiornika cofa czas. */
  private espMs(esp: number) {
    const last = this.lastEsp
    if (
      last !== null &&
      esp < last &&
      last > 2 ** 32 - 10_000_000 &&
      esp < 10_000_000
    )
      this.espOffset += 2 ** 32
    this.lastEsp = esp
    return (esp + this.espOffset) / 1000
  }

  /** Stan do UI i do czarnej skrzynki; `channel` daje długość fali do przeliczenia tempa na prędkość. */
  snapshot(channel: number | null): ActivitySnapshot {
    const f = this.features
    const lambda = wavelength(channel ?? 13)
    return {
      kind: this.calibrated ? this.kind : null,
      score: this.score,
      residual: this.residualScore,
      speedHz: f?.speedHz ?? null,
      speedMs: f?.speedHz != null ? round2(f.speedHz * lambda) : null,
      line: f?.line ?? null,
      preview: this.preview,
      previewSeq: this.previewSeq,
      previewStepHz: this.options.previewStepHz,
    }
  }

  private resetHistory() {
    this.resetGrid()
    this.prev = null
    this.typeMeans.clear()
    this.score = this.threshold === null ? null : 0
    this.residualScore = this.threshold === null ? null : 0
    this.active = false
    this.kind = this.threshold === null ? null : "still"
    this.features = null
    this.above = 0
    this.belowMs = 0
    this.recentKinds = []
  }

  private resetGrid() {
    this.ringStart = 0
    this.ringLength = 0
    this.gridT = null
    this.sinceHop = 0
    this.sinceLine = 0
    this.linePsd = null
    this.tracks = []
    this.stableLines = []
  }

  /** Odchyłka profilu od średniej swojego typu ramki (przed jej aktualizacją). */
  private deviation(frame: CsiFrame): Float32Array {
    const norm = normalize(frame.amplitude)
    const type = frameType(frame)
    const m = this.typeMeans.get(type)
    if (!m) {
      this.typeMeans.set(type, { mean: Float64Array.from(norm), n: 1 })
      return new Float32Array(SUBCARRIER_COUNT)
    }
    const x = new Float32Array(SUBCARRIER_COUNT)
    m.n = Math.min(m.n + 1, this.typeMeanSamples)
    for (let k = 0; k < SUBCARRIER_COUNT; k++) {
      x[k] = norm[k] - m.mean[k]
      m.mean[k] += x[k] / m.n
    }
    return x
  }

  private nextSlot() {
    const i = (this.ringStart + this.ringLength) % this.capacity
    if (this.ringLength < this.capacity) this.ringLength++
    else this.ringStart = (this.ringStart + 1) % this.capacity
    return this.ring[i]
  }

  private append(x: Float32Array, t: number) {
    this.nextSlot().set(x)
    this.advance(t)
  }

  /** Nowa próbka siatki: co `hopMs` liczymy widmo ruchu, co `lineHopMs` widmo linii. */
  private advance(t: number) {
    this.sinceHop += this.dt
    this.sinceLine += this.dt
    if (this.sinceLine >= this.options.lineHopMs - 1e-6) {
      this.sinceLine -= this.options.lineHopMs
      if (this.ringLength >= this.lineN) this.updateLines(t)
    }
    if (this.sinceHop >= this.options.hopMs - 1e-6) {
      this.sinceHop -= this.options.hopMs
      if (this.ringLength >= this.n) this.analyze(t)
    }
  }

  /**
   * Szeregi czasowe ostatnich `count` próbek siatki bez średniej: każda podnośna albo (components > 0)
   * rzuty na `components` składowych głównych.
   */
  private series(count: number, components: number): Float64Array[] {
    const start = this.ringLength - count
    const rows = SUBCARRIERS.map((k) => {
      const x = new Float64Array(count)
      let mean = 0
      for (let i = 0; i < count; i++) {
        x[i] = this.ring[(this.ringStart + start + i) % this.capacity][k]
        mean += x[i]
      }
      mean /= count
      for (let i = 0; i < count; i++) x[i] -= mean
      return x
    })
    if (!components) return rows
    const p = rows.length
    const cov = Array.from({ length: p }, () => new Float64Array(p))
    for (let a = 0; a < p; a++)
      for (let b = a; b < p; b++) {
        let s = 0
        const ra = rows[a]
        const rb = rows[b]
        for (let i = 0; i < count; i++) s += ra[i] * rb[i]
        cov[a][b] = cov[b][a] = s / count
      }
    const out: Float64Array[] = []
    for (let c = 0; c < components; c++) {
      // iteracja potęgowa z deflacją, start deterministyczny albo z poprzedniego okna (jak w detector.ts)
      const v =
        this.eigenvectors[c] ??
        Float64Array.from({ length: p }, (_, k) =>
          Math.sin(1.7 * (k + 1) * (c + 1) + 0.3)
        )
      const w = new Float64Array(p)
      for (let iter = 0; iter < 8; iter++) {
        orthonormalize(v, this.eigenvectors, c)
        for (let a = 0; a < p; a++) {
          let s = 0
          for (let b = 0; b < p; b++) s += cov[a][b] * v[b]
          w[a] = s
        }
        orthonormalize(w, this.eigenvectors, c)
        if (!w.some((x) => x !== 0)) break
        v.set(w)
      }
      this.eigenvectors[c] = v
      const y = new Float64Array(count)
      for (let a = 0; a < p; a++) {
        const ra = rows[a]
        const va = v[a]
        for (let i = 0; i < count; i++) y[i] += ra[i] * va
      }
      out.push(y)
    }
    return out
  }

  /** Widmo mocy ostatnich `count` próbek siatki, zsumowane po szeregach z `series`. */
  private spectrum(
    count: number,
    nfft: number,
    win: Float64Array,
    winPower: number,
    components = 0
  ) {
    const psd = new Float64Array(nfft / 2 + 1)
    const re = new Float64Array(nfft)
    const im = new Float64Array(nfft)
    const rows = this.series(count, components)
    // Dwa szeregi naraz: x + j·y w jednym FFT, potem rozdzielenie widm z symetrii.
    for (let s = 0; s < rows.length; s += 2) {
      const a = rows[s]
      const b = rows[s + 1]
      re.fill(0)
      im.fill(0)
      for (let i = 0; i < count; i++) {
        re[i] = a[i] * win[i]
        if (b !== undefined) im[i] = b[i] * win[i]
      }
      fft(re, im)
      for (let k = 0; k <= nfft / 2; k++) {
        const j = (nfft - k) % nfft
        // X = (Z_k + conj Z_{N-k}) / 2, Y = (Z_k - conj Z_{N-k}) / 2j
        const xr = (re[k] + re[j]) / 2
        const xi = (im[k] - im[j]) / 2
        const yr = (im[k] + im[j]) / 2
        const yi = (re[j] - re[k]) / 2
        psd[k] +=
          (xr * xr + xi * xi + (b !== undefined ? yr * yr + yi * yi : 0)) /
          winPower
      }
    }
    return psd
  }

  private analyze(t: number) {
    const o = this.options
    const psd = this.spectrum(
      this.n,
      this.nfft,
      this.hann,
      this.hannPower,
      o.components
    )
    const binHz = o.rate / this.nfft
    const nyq = (0.9 * o.rate) / 2
    const [m0, m1] = [o.motionBand[0], Math.min(o.motionBand[1], nyq)]
    const [n0, n1] = [o.noiseBand[0], Math.min(o.noiseBand[1], nyq)]
    const bins = (lo: number, hi: number) => [
      Math.ceil(lo / binHz),
      Math.min(psd.length - 1, Math.floor(hi / binHz)),
    ]
    const [mb0, mb1] = bins(m0, m1)
    const [nb0, nb1] = bins(n0, n1)
    let motion = 0
    for (let b = mb0; b <= mb1; b++) motion += psd[b]
    let noise = 0
    for (let b = nb0; b <= nb1; b++) noise += psd[b]
    // gęstość szumu na prążek (pasmo szumu powyżej ruchu człowieka); bez pasma szumu (za niska częstotliwość) zero
    const noiseDensity = nb1 >= nb0 ? noise / (nb1 - nb0 + 1) : 0
    const motionBins = mb1 - mb0 + 1

    // Reszta: prążki stabilnych linii zastępujemy tłem (mediana sąsiedztwa), więc zostaje ruch nieokresowy.
    let residual = motion
    for (const line of this.stableLines) {
      const halfWidth = 2 * binHz // listek główny okna Hanna
      const lo = Math.max(mb0, Math.floor((line.hz - halfWidth) / binHz))
      const hi = Math.min(mb1, Math.ceil((line.hz + halfWidth) / binHz))
      if (hi < lo) continue
      const bg = localBackground(psd, lo, hi, Math.ceil(1.5 / binHz))
      for (let b = lo; b <= hi; b++) residual -= Math.max(0, psd[b] - bg)
    }

    const measure = (energy: number) =>
      o.measure === "raw"
        ? energy
        : o.measure === "ratio"
          ? energy / Math.max(noiseDensity * motionBins, 1e-12)
          : Math.max(0, energy - noiseDensity * motionBins)
    const value = measure(motion)
    const res = measure(residual)

    // Tempo: kwantyl nadwyżki energii nad szum po częstotliwości.
    let total = 0
    const excess = new Float64Array(mb1 + 1)
    for (let b = mb0; b <= mb1; b++) {
      excess[b] = Math.max(0, psd[b] - noiseDensity)
      total += excess[b]
    }
    let speedHz: number | null = null
    if (total > 0) {
      let acc = 0
      for (let b = mb0; b <= mb1; b++) {
        acc += excess[b]
        if (acc >= o.speedQuantile * total) {
          speedHz = b * binHz
          break
        }
      }
    }

    this.features = {
      t,
      at: this.lastNow,
      value,
      residual: res,
      motionEnergy: motion * binHz,
      noiseEnergy: noise * binHz,
      speedHz,
      line: this.stableLines[0] ?? null,
    }
    this.updatePreview(psd, binHz)

    const cal = this.calibration
    if (cal) {
      cal.values.push(value)
      for (let b = 0; b < psd.length; b++) cal.psd[b] += psd[b]
      cal.windows++
      if (this.lastNow >= cal.until && cal.values.length >= 5)
        this.finishCalibration()
      return
    }
    if (this.threshold === null) return
    this.score = value / this.threshold
    this.residualScore = res / this.threshold
    this.updateState()
  }

  private finishCalibration() {
    const cal = this.calibration!
    const med = median(cal.values)
    const mad = median(cal.values.map((v) => Math.abs(v - med)))
    const { thresholdMad, thresholdFloor } = this.options
    this.threshold = Math.max(
      med + thresholdMad * mad,
      thresholdFloor * med,
      1e-9
    )
    this.calibrationPsd = cal.psd.map((v) => v / cal.windows)
    this.calibration = null
    this.score = 0
    this.residualScore = 0
    this.kind = "still"
    this.active = false
    this.above = 0
    this.belowMs = 0
  }

  /** Histereza: ruch po `enterHops` krokach ≥ 1, koniec po `exitMs` poniżej `exitScore`. */
  private updateState() {
    const o = this.options
    const score = this.score!
    const residual = this.residualScore!
    const f = this.features!
    // klasa chwilowa
    let instant: ActivityKind
    if (score < 1) instant = "still"
    else if (residual < 1 && f.line) instant = "periodic"
    else instant = (f.speedHz ?? 0) >= o.fastHz ? "fast" : "slow"

    if (instant !== "still") {
      this.belowMs = 0
      if (++this.above >= o.enterHops) this.active = true
    } else {
      this.above = 0
    }
    if (score < o.exitScore) this.belowMs += o.hopMs
    else if (score < 1) this.belowMs = 0
    if (this.active && this.belowMs >= o.exitMs) this.active = false

    if (instant !== "still") {
      this.recentKinds.push(instant)
      if (this.recentKinds.length > 4) this.recentKinds.shift()
    }
    // W trakcie ruchu klasa = najczęstsza z ostatniej sekundy (bez migania między „szybki” i „powolny”).
    this.kind = this.active ? mostCommon(this.recentKinds) : "still"
  }

  /** Dłuższe okno do wykrywania linii: uśrednione widmo, linie ponad sąsiedztwem i ich stabilność. */
  private updateLines(t: number) {
    const o = this.options
    const psd = this.spectrum(
      this.lineN,
      this.lineNfft,
      this.lineHann,
      this.lineHannPower
    )
    const alpha = Math.min(1, o.lineHopMs / o.lineAverageMs)
    if (!this.linePsd) this.linePsd = psd
    else
      for (let b = 0; b < psd.length; b++)
        this.linePsd[b] += alpha * (psd[b] - this.linePsd[b])
    const avg = this.linePsd
    const binHz = o.rate / this.lineNfft
    const nyq = (0.9 * o.rate) / 2
    const lo = Math.max(2, Math.ceil(o.lineBand[0] / binHz))
    const hi = Math.min(
      avg.length - 3,
      Math.floor(Math.min(o.lineBand[1], nyq) / binHz)
    )
    const ring = Math.ceil(1.5 / binHz)
    const peaks: { hz: number; prom: number }[] = []
    for (let b = lo; b <= hi; b++) {
      if (avg[b] < avg[b - 1] || avg[b] < avg[b + 1]) continue
      const bg = localBackground(avg, b - 2, b + 2, ring)
      const prom = bg > 0 ? avg[b] / bg : 0
      if (prom >= o.lineProminence) {
        // środek ciężkości 3 prążków: dokładniejsza częstotliwość niż sam prążek
        const s = avg[b - 1] + avg[b] + avg[b + 1]
        const hz =
          ((b - 1) * avg[b - 1] + b * avg[b] + (b + 1) * avg[b + 1]) / s
        peaks.push({ hz: hz * binHz, prom })
      }
    }
    this.peakProminence = Math.max(0, ...peaks.map((p) => p.prom))
    // Śledzenie: linia trwa, dopóki w kolejnych widmach jest szczyt w tolerancji częstotliwości.
    const next: typeof this.tracks = []
    for (const p of peaks) {
      const old = this.tracks.find(
        (tr) => Math.abs(tr.hz - p.hz) <= o.lineToleranceHz
      )
      next.push(
        old
          ? {
              hz: old.hz + 0.3 * (p.hz - old.hz),
              since: old.since,
              seen: t,
              prom: p.prom,
            }
          : { hz: p.hz, since: t, seen: t, prom: p.prom }
      )
    }
    this.tracks = next
    this.stableLines = next
      .filter(
        (tr) =>
          t - tr.since >=
          (tr.prom >= o.lineStrongProminence ? o.lineStrongMs : o.lineStableMs)
      )
      .sort((a, b) => b.prom - a.prom)
      .map((tr) => ({
        hz: round2(tr.hz),
        prominence: round2(tr.prom),
        stableS: round2((t - tr.since) / 1000),
      }))
  }

  /** Kolumna spektrogramu do UI: dB względem średniego widma kalibracji, w przedziałach `previewStepHz`. */
  private updatePreview(psd: Float64Array, binHz: number) {
    const ref = this.calibrationPsd
    if (!ref) return
    const { previewMaxHz, previewStepHz } = this.options
    const maxHz = Math.min(previewMaxHz, (0.9 * this.options.rate) / 2)
    const cells = Math.floor(maxHz / previewStepHz)
    const out: number[] = []
    for (let c = 0; c < cells; c++) {
      const b0 = Math.ceil((c * previewStepHz) / binHz)
      const b1 = Math.max(b0, Math.ceil(((c + 1) * previewStepHz) / binHz) - 1)
      let s = 0
      let r = 0
      for (let b = b0; b <= b1 && b < psd.length; b++) {
        s += psd[b]
        r += ref[b]
      }
      out.push(
        Math.round(
          10 * Math.log10(Math.max(s, 1e-12) / Math.max(r, 1e-12)) * 10
        ) / 10
      )
    }
    this.preview = out
    this.previewSeq++
  }
}

/** Mediana prążków w pierścieniu `ring` wokół przedziału [lo, hi] (bez samego przedziału). */
function localBackground(
  psd: Float64Array,
  lo: number,
  hi: number,
  ring: number
) {
  const xs: number[] = []
  for (let b = lo - ring; b < lo; b++) if (b >= 1) xs.push(psd[b])
  for (let b = hi + 1; b <= hi + ring; b++) if (b < psd.length) xs.push(psd[b])
  return xs.length ? median(xs) : 0
}

/** Ortogonalizuje `v` względem `count` pierwszych wektorów bazy (Gram-Schmidt) i normalizuje. */
function orthonormalize(v: Float64Array, basis: Float64Array[], count: number) {
  for (let j = 0; j < count; j++) {
    const b = basis[j]
    let d = 0
    for (let k = 0; k < v.length; k++) d += v[k] * b[k]
    for (let k = 0; k < v.length; k++) v[k] -= d * b[k]
  }
  let norm = 0
  for (let k = 0; k < v.length; k++) norm += v[k] * v[k]
  norm = Math.sqrt(norm)
  if (norm > 0) for (let k = 0; k < v.length; k++) v[k] /= norm
}

function mostCommon(kinds: ActivityKind[]): ActivityKind {
  const counts = new Map<ActivityKind, number>()
  for (const k of kinds) counts.set(k, (counts.get(k) ?? 0) + 1)
  let best: ActivityKind = kinds.at(-1) ?? "still"
  for (const [k, n] of counts) if (n > (counts.get(best) ?? 0)) best = k
  return best
}

function nextPow2(n: number) {
  return 1 << Math.ceil(Math.log2(Math.max(2, n)))
}

function hannWindow(n: number) {
  return Float64Array.from(
    { length: n },
    (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n)
  )
}

function round2(x: number) {
  return Math.round(x * 100) / 100
}

const fftTables = new Map<
  number,
  { rev: Uint32Array; cos: Float64Array; sin: Float64Array }
>()

/** FFT radix-2 w miejscu (długość = potęga 2), z tablicami zapamiętanymi dla każdej długości. */
export function fft(re: Float64Array, im: Float64Array) {
  const n = re.length
  let tables = fftTables.get(n)
  if (!tables) {
    const bits = Math.log2(n)
    const rev = new Uint32Array(n)
    for (let i = 0; i < n; i++) {
      let r = 0
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
      rev[i] = r
    }
    const cos = new Float64Array(n / 2)
    const sin = new Float64Array(n / 2)
    for (let k = 0; k < n / 2; k++) {
      cos[k] = Math.cos((2 * Math.PI * k) / n)
      sin[k] = -Math.sin((2 * Math.PI * k) / n)
    }
    tables = { rev, cos, sin }
    fftTables.set(n, tables)
  }
  const { rev, cos, sin } = tables
  for (let i = 0; i < n; i++) {
    const j = rev[i]
    if (i < j) {
      const tr = re[i]
      re[i] = re[j]
      re[j] = tr
      const ti = im[i]
      im[i] = im[j]
      im[j] = ti
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1
    const step = n / len
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step]
        const wi = sin[k * step]
        const a = i + k
        const b = a + half
        const tr = re[b] * wr - im[b] * wi
        const ti = re[b] * wi + im[b] * wr
        re[b] = re[a] - tr
        im[b] = im[a] - ti
        re[a] += tr
        im[a] += ti
      }
    }
  }
}
