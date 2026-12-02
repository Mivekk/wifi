import { dot, median, normalize, std } from "./math"
import { frameType, SUBCARRIER_COUNT, type CsiFrame } from "./parse"

// Detektor ruchu. Czysta logika bez I/O: ten sam kod działa na żywo (engine.ts)
// i przy odtwarzaniu nagrań (scripts/evaluate.ts), więc zmierzone wyniki dotyczą dokładnie tego, co działa w demo.
//
// Potok dla każdej ramki:
// 1. amplituda / średnia amplituda ramki: usuwa skoki AGC, zostaje kształt kanału,
//    a od wyniku odejmujemy średni profil danego typu ramki (HT40 / legacy20 różnią się profilem
//    i o ~6 dB RSSI, a ich proporcja zmienia się w czasie, więc bez tego przełączanie typów wygląda jak ruch),
// 2. uśrednienie `blockFrames` kolejnych ramek: w spoczynku szum CSI jest prawie biały
//    (pomiar 2026-12-01: odchylenie 0,0555, z czego 0,0531 to szum z ramki na ramkę), a ruch człowieka jest wolny,
// 3. cecha z okna `windowBlocks` bloków:
//    - "std": średnie odchylenie standardowe podnośnych (wersja pierwsza),
//    - "pca": energia `components` składowych głównych. Ruch zmienia podnośne w skorelowany sposób
//      (jedna poruszająca się ścieżka daje zmianę rzędu ~2), a szum jest niezależny, więc PCA zbiera sygnał z całego pasma,
// 4. opcjonalnie drugi kanał "rssi": zmienność mocy odbieranej, którą normalizacja z pkt 1 usuwa
//    (np. ciało blisko anteny nadajnika tłumi sygnał na wszystkich podnośnych naraz),
// 5. opcjonalnie trzeci kanał "phase": ten sam potok (odchyłka od średniej typu, bloki, PCA) na oczyszczonej fazie
//    (CsiFrame.phase, sanitizePhase w parse.ts); offline AUC dojście vs cisza 0,83 i 0,92 wobec 0,68 i 0,76 dla amplitudy
//    na 2 z 3 nagrań, bez dodatkowych fałszywych alarmów w ciszy (docs/experiments.md, 2026-12-02),
// 6. próg z kalibracji pustej strefy, osobno dla każdego kanału; wynik = max(wartość / próg).

export type DetectorOptions = {
  /** odejmuj średni profil i RSSI osobno dla każdego typu ramki */
  perTypeMean: boolean
  blockFrames: number
  windowBlocks: number
  reducer: "std" | "pca"
  components: number
  useRssi: boolean
  /** kanał oczyszczonej fazy (PCA jak dla amplitudy) */
  usePhase: boolean
  calibrationMs: number
  /** próg = max(mediana + k·MAD, floor·mediana) wartości z kalibracji */
  thresholdMad: number
  thresholdFloor: number
  /** alarm włącza się po `enterBlocks` blokach powyżej progu, gaśnie po `exitBlocks` blokach poniżej 0,8 progu */
  enterBlocks: number
  exitBlocks: number
  /** średnia typu ramki z ostatnich ~tylu ramek (500 = 10 s przy 50 pkt/s) */
  typeMeanFrames: number
}

export const DEFAULT_OPTIONS: DetectorOptions = {
  perTypeMean: true,
  blockFrames: 5,
  windowBlocks: 20,
  reducer: "pca",
  components: 2,
  useRssi: true,
  usePhase: true,
  calibrationMs: 10_000,
  thresholdMad: 8,
  thresholdFloor: 1.5,
  enterBlocks: 2,
  // 4 s (40 bloków po 5 ramek) poniżej 0,8 progu, zanim alarm zgaśnie: chodzenie ma przerwy, a przy 1 s
  // alarm migał. Część wariantu z badania z progiem RSSI 2,8 dB.
  exitBlocks: 40,
  typeMeanFrames: 500,
}

/** Pierwsza wersja detektora (std w oknie 1 s, bez filtra), zostawiona do porównań. */
export const V1_OPTIONS: DetectorOptions = {
  perTypeMean: false,
  blockFrames: 1,
  windowBlocks: 50,
  reducer: "std",
  components: 0,
  useRssi: false,
  usePhase: false,
  calibrationMs: 5_000,
  thresholdMad: 6,
  thresholdFloor: 1.8,
  enterBlocks: 1,
  exitBlocks: 25,
  typeMeanFrames: 500,
}

/** Minimalne progi chronią przed dzieleniem przez ~0 (np. RSSI potrafi stać w miejscu co do 1 dB). */
/**
 * Minimalne progi. RSSI: odchylenie RSSI w oknie 2 s w hali przy pustej strefie dochodziło do 2,3 dB, a przy chodzeniu
 * do 3,3 dB; z progiem 0,3 dB kanał RSSI dawał prawie wszystkie fałszywe alarmy. Próg 2,8 dB: w rundzie 2 nagrania
 * z etykietami 0% alarmu w pustej strefie (było 55%) i 83% wykrytych dojść (było 67%) (badanie 2026-12-01).
 */
const MIN_THRESHOLD = { amp: 1e-4, rssi: 2.8, phase: 1e-4 }
const ALARM_EXIT_RATIO = 0.8
/** Przerwa w ramkach dłuższa niż to (np. nadajnik odłączony i przestawiony) zeruje historię detektora. */
const HISTORY_GAP_MS = 3000

type ChannelName = keyof typeof MIN_THRESHOLD

type Channel = {
  value: number
  threshold: number | null
  calibration: number[]
}

export class MotionDetector {
  readonly options: DetectorOptions
  readonly channels: Record<ChannelName, Channel> = {
    amp: { value: 0, threshold: null, calibration: [] },
    rssi: { value: 0, threshold: null, calibration: [] },
    phase: { value: 0, threshold: null, calibration: [] },
  }
  alarm = false
  /**
   * Skok cechy ruchu w ostatniej kalibracji: maksimum / mediana. Wysoki = ktoś przeszedł przez strefę w trakcie.
   * Porównanie kalibracji z samą sobą, więc nie zależy od poziomu ruchu w tle (hala, długie łącze).
   */
  calibrationBurst: number | null = null
  /** średni profil amplitudy z kalibracji (pusta strefa) */
  baseline: Float32Array | null = null

  private blockSum = new Float64Array(SUBCARRIER_COUNT)
  private blockRssi = 0
  private blockCount = 0
  private blocks: Float32Array[] = []
  private rssiBlocks: number[] = []
  private eigenvectors: Float64Array[] = []
  private typeMeans = new Map<
    string,
    { profile: Float64Array; rssi: number; n: number }
  >()
  private phaseSum = new Float64Array(SUBCARRIER_COUNT)
  private phaseBlocks: Float32Array[] = []
  private phaseEigenvectors: Float64Array[] = []
  private phaseMeans = new Map<string, { profile: Float64Array; n: number }>()
  private above = 0
  private below = 0
  private lastFrameAt: number | null = null
  private calibration: {
    until: number
    durationMs: number
    profile: Float64Array
    frames: number
  } | null = null

  constructor(options: Partial<DetectorOptions> = {}) {
    this.options = { ...DEFAULT_OPTIONS, ...options }
  }

  get calibrating() {
    return this.calibration !== null
  }

  get calibrated() {
    return this.channels.amp.threshold !== null
  }

  /** Wynik ruchu: >1 oznacza przekroczenie progu w którymkolwiek kanale. */
  get score(): number | null {
    if (!this.calibrated) return null
    return Math.max(
      ...this.activeChannels().map((name) => this.channelScore(name) ?? 0)
    )
  }

  channelScore(name: ChannelName): number | null {
    const ch = this.channels[name]
    return ch.threshold ? ch.value / ch.threshold : null
  }

  calibrate(now: number, durationMs = this.options.calibrationMs) {
    // Kalibracja liczy się tylko z nowych danych: po przestawieniu płytki stare średnie typów
    // i okno doganiałyby nowy profil przez ~20 s i zawyżały próg.
    this.resetHistory()
    this.calibration = {
      until: now + durationMs,
      durationMs,
      profile: new Float64Array(SUBCARRIER_COUNT),
      frames: 0,
    }
    for (const name of this.activeChannels())
      this.channels[name].calibration = []
    this.alarm = false
  }

  /** Przetwarza ramkę i zwraca jej znormalizowaną amplitudę (do wizualizacji). */
  push(frame: CsiFrame, now: number): Float32Array {
    if (this.lastFrameAt !== null && now - this.lastFrameAt > HISTORY_GAP_MS) {
      this.resetHistory()
      // Kalibracja przerwana przerwą w danych zaczyna się od nowa (inaczej skończyłaby się na ~2 s danych).
      if (this.calibration) this.calibrate(now, this.calibration.durationMs)
    }
    this.lastFrameAt = now
    const norm = normalize(frame.amplitude)
    const [shape, rssi] = this.options.perTypeMean
      ? this.removeTypeMean(frame, norm)
      : [norm, frame.rssi]
    for (let k = 0; k < SUBCARRIER_COUNT; k++) this.blockSum[k] += shape[k]
    this.blockRssi += rssi
    if (this.options.usePhase) {
      const dev = this.removePhaseMean(frame)
      for (let k = 0; k < SUBCARRIER_COUNT; k++) this.phaseSum[k] += dev[k]
    }
    this.blockCount++

    if (this.calibration) {
      for (let k = 0; k < SUBCARRIER_COUNT; k++)
        this.calibration.profile[k] += norm[k]
      this.calibration.frames++
    }
    if (this.blockCount >= this.options.blockFrames) this.closeBlock(now)
    return norm
  }

  private resetHistory() {
    // Po przerwie w danych stary wynik i alarm nie opisują już kanału.
    this.channels.amp.value = 0
    this.channels.rssi.value = 0
    this.channels.phase.value = 0
    this.above = 0
    this.below = 0
    this.alarm = false
    this.typeMeans.clear()
    this.blocks = []
    this.rssiBlocks = []
    this.blockSum.fill(0)
    this.blockRssi = 0
    this.blockCount = 0
    this.phaseMeans.clear()
    this.phaseBlocks = []
    this.phaseSum.fill(0)
  }

  /**
   * Odchyłka fazy od średniej typu ramki (zawsze z odejmowaniem, bo offset fazy zależy od typu),
   * zawinięta do (−π, π]; pierwsza ramka typu daje zera.
   */
  private removePhaseMean(frame: CsiFrame) {
    const type = frameType(frame)
    const dev = new Float64Array(SUBCARRIER_COUNT)
    const mean = this.phaseMeans.get(type)
    if (!mean) {
      this.phaseMeans.set(type, {
        profile: Float64Array.from(frame.phase),
        n: 1,
      })
      return dev
    }
    mean.n = Math.min(mean.n + 1, this.options.typeMeanFrames)
    for (let k = 0; k < SUBCARRIER_COUNT; k++) {
      const d = frame.phase[k] - mean.profile[k]
      dev[k] = Math.atan2(Math.sin(d), Math.cos(d))
      mean.profile[k] += dev[k] / mean.n
    }
    return dev
  }

  /** Odchyłka ramki od średniej swojego typu (przed jej aktualizacją); pierwsza ramka typu daje zera. */
  private removeTypeMean(
    frame: CsiFrame,
    norm: Float32Array
  ): [Float32Array, number] {
    const type = frameType(frame)
    const mean = this.typeMeans.get(type)
    if (!mean) {
      this.typeMeans.set(type, {
        profile: Float64Array.from(norm),
        rssi: frame.rssi,
        n: 1,
      })
      return [new Float32Array(SUBCARRIER_COUNT), 0]
    }
    const shape = norm.map((v, k) => v - mean.profile[k])
    const rssi = frame.rssi - mean.rssi
    // średnia z ostatnich ~typeMeanFrames ramek: wolne dryfy, nie ruch
    mean.n = Math.min(mean.n + 1, this.options.typeMeanFrames)
    for (let k = 0; k < SUBCARRIER_COUNT; k++)
      mean.profile[k] += shape[k] / mean.n
    mean.rssi += rssi / mean.n
    return [shape, rssi]
  }

  private activeChannels(): ChannelName[] {
    const names: ChannelName[] = ["amp"]
    if (this.options.useRssi) names.push("rssi")
    if (this.options.usePhase) names.push("phase")
    return names
  }

  private closeBlock(now: number) {
    const { windowBlocks } = this.options
    const block = new Float32Array(SUBCARRIER_COUNT)
    for (let k = 0; k < SUBCARRIER_COUNT; k++)
      block[k] = this.blockSum[k] / this.blockCount
    this.blocks.push(block)
    this.rssiBlocks.push(this.blockRssi / this.blockCount)
    if (this.options.usePhase) {
      this.phaseBlocks.push(
        Float32Array.from(this.phaseSum, (s) => s / this.blockCount)
      )
      this.phaseSum.fill(0)
    }
    if (this.blocks.length > windowBlocks) {
      this.blocks.shift()
      this.rssiBlocks.shift()
      if (this.options.usePhase) this.phaseBlocks.shift()
    }
    this.blockSum.fill(0)
    this.blockRssi = 0
    this.blockCount = 0
    if (this.blocks.length < Math.max(3, windowBlocks / 2)) return

    this.channels.amp.value =
      this.options.reducer === "pca"
        ? principalEnergy(
            this.blocks,
            this.options.components,
            this.eigenvectors
          )
        : meanStd(this.blocks)
    this.channels.rssi.value = std(this.rssiBlocks)
    if (this.options.usePhase)
      this.channels.phase.value = principalEnergy(
        this.phaseBlocks,
        this.options.components,
        this.phaseEigenvectors
      )

    const windowFull = this.blocks.length >= windowBlocks
    if (this.calibration) this.updateCalibration(now, windowFull)
    else this.updateAlarm()
  }

  private updateCalibration(now: number, windowFull: boolean) {
    const cal = this.calibration!
    if (windowFull) {
      for (const name of this.activeChannels()) {
        this.channels[name].calibration.push(this.channels[name].value)
      }
    }
    if (now < cal.until || this.channels.amp.calibration.length < 5) return

    const values = this.channels.amp.calibration
    this.calibrationBurst = Math.max(...values) / (median(values) || 1)
    const { thresholdMad, thresholdFloor } = this.options
    for (const name of this.activeChannels()) {
      const values = this.channels[name].calibration
      const med = median(values)
      const mad = median(values.map((v) => Math.abs(v - med)))
      this.channels[name].threshold = Math.max(
        med + thresholdMad * mad,
        thresholdFloor * med,
        MIN_THRESHOLD[name]
      )
    }
    this.baseline = Float32Array.from(cal.profile, (s) => s / cal.frames)
    this.calibration = null
    this.alarm = false
    this.above = 0
    this.below = 0
  }

  private updateAlarm() {
    const score = this.score
    if (score === null) return
    if (score > 1) {
      this.below = 0
      if (++this.above >= this.options.enterBlocks) this.alarm = true
    } else {
      this.above = 0
      // licznik kolejnych bloków poniżej 0,8 progu (wynik 0,8–1 go zeruje)
      this.below = score < ALARM_EXIT_RATIO ? this.below + 1 : 0
      if (this.below >= this.options.exitBlocks) this.alarm = false
    }
  }
}

function meanStd(rows: Float32Array[]) {
  let total = 0
  for (let k = 0; k < SUBCARRIER_COUNT; k++) total += std(rows.map((r) => r[k]))
  return total / SUBCARRIER_COUNT
}

/**
 * Pierwiastek z sumy `components` największych wartości własnych macierzy kowariancji okna
 * (iteracja potęgowa z deflacją). `warm` przechowuje wektory własne między wywołaniami,
 * więc kilka iteracji wystarcza, bo okno przesuwa się o jeden blok.
 */
export function principalEnergy(
  rows: ArrayLike<number>[],
  components: number,
  warm: Float64Array[]
) {
  const n = rows.length
  const p = rows[0].length
  const mean = new Float64Array(p)
  for (const r of rows) for (let k = 0; k < p; k++) mean[k] += r[k] / n
  const X = rows.map((r) => Float64Array.from(r, (v, k) => v - mean[k]))

  let energy = 0
  for (let c = 0; c < components; c++) {
    // Start deterministyczny (powtarzalny replay). Nie wektor jedynek: po normalizacji z kroku 1
    // suma podnośnych w każdej ramce jest stała, więc kierunek jedynek ma zerową wariancję.
    const v =
      warm[c] ??
      Float64Array.from({ length: p }, (_, k) =>
        Math.sin(1.7 * (k + 1) * (c + 1) + 0.3)
      )
    let lambda = 0
    for (let iter = 0; iter < 6; iter++) {
      orthogonalize(v, warm, c)
      const u = X.map((row) => dot(row, v))
      lambda = dot(u, u) / n
      const w = new Float64Array(p)
      for (let i = 0; i < n; i++)
        for (let k = 0; k < p; k++) w[k] += (X[i][k] * u[i]) / n
      orthogonalize(w, warm, c)
      if (dot(w, w) === 0) break
      v.set(w)
    }
    warm[c] = v
    energy += lambda
  }
  return Math.sqrt(energy)
}

/** Ortogonalizuje `v` względem `count` pierwszych wektorów bazy (Gram-Schmidt) i normalizuje. */
function orthogonalize(v: Float64Array, basis: Float64Array[], count: number) {
  for (let j = 0; j < count; j++) {
    const b = basis[j]
    const d = dot(v, b)
    for (let k = 0; k < v.length; k++) v[k] -= d * b[k]
  }
  const norm = Math.sqrt(dot(v, v))
  if (norm > 0) for (let k = 0; k < v.length; k++) v[k] /= norm
}
