import { principalEnergy } from "./detector"
import { localize, type Localization } from "./localize"
import { median, normalize, quantile, std } from "./math"
import { frameType, SUBCARRIER_COUNT, type CsiFrame } from "./parse"
import { LINK_LENGTH, LINKS, type Link } from "./zone"

// Detektor obecności i przybliżona lokalizacja. Czysta logika bez I/O, jak detector.ts.
//
// Każda ramka: znormalizowany profil minus profil pustej strefy (z kalibracji, osobno dla typu ramki),
// zrzutowany na `coefficients` pierwszych współczynników DCT po podnośnych (kształt kanału jest gładki
// w częstotliwości, szum nie). Obecność = max z kanałów w `scoreChannels` (wynik > 1 = ktoś/coś jest):
// - kształt: średnia odchyłka z 3 s w jednostkach szumu z kalibracji (wykrywa też przedmioty),
// - moc: zmiana RSSI względem pustej strefy (np. ciało na linii nadajnik–odbiornik),
// - tryb transmisji (rate): średni indeks MCS ramek HT w 3 s ponad poziom z kalibracji. Kontrola prędkości nadajnika
//   podnosi MCS, gdy łącze 40 MHz się poprawia, a MCS opisuje też drugą połowę pasma, której CSI nie widzimy.
//   Jednostronnie: zakłócenia tylko obniżają MCS, więc mogą ten sygnał zamaskować, ale nie podrobić.
//   W nagraniu z etykietami MCS w kalibracji i w pustej strefie był równy poziomowi kalibracji, a przy stojącej
//   osobie rósł do ~1,6–1,8 (badanie 2026-12-01). Zniknie po przejściu firmware na stałą prędkość nadawania.
// Mikroruch (PCA w 6 s) i odcisk (podobieństwo do nauczonych punktów) są liczone i pokazywane, ale nie decydują:
// odciski po dryfie kanału pasowały do pustej strefy (17% fałszywej obecności już w rundzie 1, 68% na końcu nagrania),
// a mikroruch dawał wynik >1 w pustej strefie (próg z nakładających się okien z kalibracji).
// Dryf profilu odniesienia doganiamy osobną histerezą liczoną tylko z kanałów CSI (bez rate): sygnał MCS nie mówi
// nic o tym, czy profil odniesienia jest „skażony” osobą, a gdy blokował doganianie, obecność wisiała w nieskończoność.
//
// Lokalizacja (localize.ts): rozkład pozycji na siatce mapy, liczony cały czas. Bez nauczonych punktów wynika tylko
// z fizyki łącza i jest symetryczny: w wolnej przestrzeni pozycje symetryczne względem linii nadajnik–odbiornik
// i względem jej środka dają te same długości ścieżek, a pasmo 20 MHz rozróżnia opóźnienia dopiero co ~15 m.
// Pomieszczenie (ściany, meble, anteny) tę symetrię łamie, więc każdy odcisk z kliknięcia na mapie wyostrza rozkład.
// Odcisk ma też wymiar MCS (waga `locRateWeight`). Przed dodaniem odcisku zapisujemy, gdzie model widział osobę:
// to krzywa uczenia (błąd przewidywania nowego punktu).

export type PresenceOptions = {
  blockFrames: number
  coefficients: number
  /** okno profilu (kształt, moc) i okno mikroruchu, w blokach */
  staticBlocks: number
  microBlocks: number
  /** progi kształtu i mocy: max(kwantyl 0,99 z kalibracji, 1) · margin */
  staticMargin: number
  /** próg mikroruchu: max(mediana + k·MAD, floor·mediana) z kalibracji */
  microMad: number
  microFloor: number
  /** odcisk pasuje, gdy d²(punkt) < ratio · d²(pusta strefa) */
  anchorRatio: number
  enterBlocks: number
  exitBlocks: number
  exitScore: number
  learnGoMs: number
  learnHoldMs: number
  /** łącze tego detektora: jego geometria daje fizyczne założenie wstępne lokalizacji */
  link: Link
  /** okno średniego MCS ramek HT (jak okno profilu) */
  rateWindowMs: number
  /** najmniejsza liczona zmiana MCS (próg = max(margin · kwantyl 0,99 z kalibracji, ta wartość)) */
  rateMinShift: number
  /** waga wymiaru MCS w lokalizacji (0 = wyłączony); jednostka = rateMinShift / 2 */
  locRateWeight: number
  /** kanały, które decydują o obecności (wynik = ich maksimum) */
  scoreChannels: PresenceChannel[]
  /** czy kanał MCS może wstrzymywać doganianie dryfu profilu (false = osobna histereza tylko z kanałów CSI) */
  rateGatesAdaptation: boolean
}

export const DEFAULT_PRESENCE_OPTIONS: PresenceOptions = {
  blockFrames: 5,
  coefficients: 8,
  staticBlocks: 30,
  microBlocks: 60,
  staticMargin: 2,
  microMad: 8,
  microFloor: 1.5,
  anchorRatio: 0.5,
  enterBlocks: 10,
  // Nieruchomy człowiek daje słabszy sygnał niż wchodzący, więc gasimy dopiero po 3 s poniżej 0,75 progu.
  // Niżej nie: pusta strefa na danych spoza kalibracji stoi na ~0,74 progu (mediana, pomiar 2026-12-01).
  exitBlocks: 30,
  exitScore: 0.75,
  learnGoMs: 5000,
  // 5 s stania: lepszy odcisk i dość danych, żeby ocenić obecność w tym punkcie (okno profilu to 3 s).
  learnHoldMs: 5000,
  rateWindowMs: 3000,
  rateMinShift: 0.5,
  locRateWeight: 0.5,
  scoreChannels: ["shape", "rssi", "rate"],
  rateGatesAdaptation: false,
  link: LINKS[0],
}

/** Dolne granice szumu (w jednostkach znormalizowanej amplitudy i dB). */
const SIGMA_FLOOR = { shape: 0.003, rssi: 0.3 }
/**
 * RSSI jest kwantowane co 1 dB i tyle potrafi skoczyć bez powodu (w spoczynku kanał doszedł do 1,03 progu),
 * a ciało na linii nadajnik–odbiornik tłumi zwykle 3–10 dB, więc próg mocy to co najmniej 2 dB.
 */
const MIN_RSSI_THRESHOLD_DB = 2
/** Typ ramki z mniejszą liczbą ramek w kalibracji ma zbyt zaszumiony profil odniesienia i jest pomijany. */
const MIN_TYPE_FRAMES = 25
/** Najmniej bloków z fazy stania, z których powstaje odcisk (~1 s danych). */
const MIN_HOLD_BLOCKS = 10
/** Profil odniesienia dogania dryf ze stałą czasową ~ADAPT_FRAMES ramek (~30 s), gdy nikogo nie ma i wynik < progu. */
const ADAPT_FRAMES = 1500
const ADAPT_BELOW_SCORE = 1

export type PresenceChannel = "shape" | "rssi" | "micro" | "anchor" | "rate"

type Baseline = { profile: Float64Array; rssi: number }
type CalibrationFrame = {
  type: string
  norm: Float32Array
  rssi: number
  t: number
  mcs: number | null
}
type Block = { c: Float64Array; rssi: number }
type Anchor = {
  id: number
  x: number
  y: number
  c: Float64Array
  mcs: number | null
}
type Learning = {
  x: number
  y: number
  holdAt: number
  until: number
  sum: Float64Array
  blocks: number
  mcsSum: number
  mcsN: number
}

export type LearningStatus = {
  x: number
  y: number
  phase: "go" | "hold"
  remainingMs: number
}

export class PresenceDetector {
  readonly options: PresenceOptions
  present = false
  /**
   * Diagnostyka kalibracji: ile powolnej zmienności (bloki ramek) było ponad biały szum z różnic kolejnych ramek.
   * Tylko do czarnej skrzynki, nie do ostrzeżeń: w hali z długim łączem przy pustej strefie wychodzi 6,8–10×
   * (zrzuty 2026-12-01), bo kanał zmieniają też ludzie poza strefą, więc ten poziom nie mówi, czy strefa była pusta.
   */
  calibrationMotion: number | null = null
  /** powód nieudanej ostatniej kalibracji (null = udana albo trwa) */
  calibrationFailed: string | null = null
  /** wynik każdego kanału względem jego progu (null = kanał nieaktywny) */
  readonly channels: Record<PresenceChannel, number | null> = {
    shape: null,
    rssi: null,
    micro: null,
    anchor: null,
    rate: null,
  }
  private basis: Float64Array[]
  private baselines = new Map<string, Baseline>()
  private calib: {
    sigma: Float64Array
    /** progi: kształt (RMS z-score), zmiana RSSI w dB, mikroruch (energia PCA) */
    shape: number
    rssiDb: number
    micro: number | null
    /** średni MCS ramek HT w kalibracji i próg jego jednostronnego wzrostu */
    mcs: number | null
    rateThr: number
  } | null = null
  /** MCS ostatnich ramek HT (okno rateWindowMs) */
  private rateWin: { t: number; v: number }[] = []
  private calibratedAt = 0
  private lastNow = 0
  /** średni MCS z chwili zamknięcia bloku, razem z `current` (do lokalizacji) */
  private currentMcs: number | null = null
  /** estimate() zależy tylko od stanu bloków: wynik zapamiętany do następnego bloku */
  private estimateCache: {
    current: Float64Array
    anchors: number
    value: Localization
  } | null = null

  private blockSum: Float64Array
  private blockRssi = 0
  private blockCount = 0
  private blocks: Block[] = []
  private eigenvectors: Float64Array[] = []
  /** średnia odchyłka profilu od pustej strefy w oknie statycznym (współczynniki DCT) */
  private current: Float64Array | null = null
  private above = 0
  private below = 0
  private calibration: { until: number; frames: CalibrationFrame[] } | null =
    null

  private anchors: Anchor[] = []
  private nextAnchorId = 1
  /** błąd przewidywania kolejnych punktów przed ich nauczeniem, w odległościach nadajnik–odbiornik */
  private curve: number[] = []
  /** ostatnio nauczony punkt i przewidywanie modelu tuż przed jego nauczeniem (do łącznej krzywej uczenia) */
  lastLearned: {
    id: number
    x: number
    y: number
    before: Localization
  } | null = null
  private learning: Learning | null = null

  constructor(options: Partial<PresenceOptions> = {}) {
    this.options = { ...DEFAULT_PRESENCE_OPTIONS, ...options }
    this.basis = dctBasis(this.options.coefficients, SUBCARRIER_COUNT)
    this.blockSum = new Float64Array(this.options.coefficients)
  }

  get calibrated() {
    return this.calib !== null
  }

  get calibrating() {
    return this.calibration !== null
  }

  get score(): number | null {
    if (!this.calib) return null
    return Math.max(
      0,
      ...this.options.scoreChannels.map((n) => this.channels[n] ?? 0)
    )
  }

  /** wynik dla bramki doganiania dryfu (bez kanału MCS, gdy rozdzielone) */
  private get adaptScore(): number | null {
    if (!this.calib) return null
    if (this.options.rateGatesAdaptation) return this.score
    return Math.max(
      0,
      ...this.options.scoreChannels
        .filter((n) => n !== "rate")
        .map((n) => this.channels[n] ?? 0)
    )
  }
  /** stan „ktoś jest” dla bramki doganiania dryfu (osobna histereza na kanałach CSI) */
  private adaptPresent = false
  private adaptAbove = 0
  private adaptBelow = 0

  calibrate(now: number, durationMs: number) {
    this.calibration = { until: now + durationMs, frames: [] }
    // Odcisk nie może powstać na pograniczu starej i nowej kalibracji.
    this.learning = null
    this.calibrationFailed = null
    this.present = false
    this.adaptPresent = false
  }

  push(frame: CsiFrame, now: number) {
    const type = frameType(frame)
    const norm = normalize(frame.amplitude)
    const mcs = frame.sigMode === 1 ? frame.mcs : null
    this.lastNow = now
    if (this.calibration) {
      this.calibration.frames.push({
        type,
        norm,
        rssi: frame.rssi,
        t: now,
        mcs,
      })
      if (now >= this.calibration.until) this.finishCalibration(now)
      return
    }
    if (mcs !== null && Number.isFinite(mcs)) {
      this.rateWin.push({ t: now, v: mcs })
      const l = this.learning
      if (l && now >= l.holdAt && now < l.until) {
        l.mcsSum += mcs
        l.mcsN++
      }
    }
    const base = this.baselines.get(type)
    if (!base) return // typ ramki, którego nie było w kalibracji

    const c = this.project(norm, base)
    for (let j = 0; j < c.length; j++) this.blockSum[j] += c[j]
    this.blockRssi += frame.rssi - base.rssi
    // Dryf kanału: profil odniesienia powoli dogania kanał, ale tylko gdy strefa jest pewnie pusta.
    if (
      !(this.options.rateGatesAdaptation ? this.present : this.adaptPresent) &&
      !this.learning &&
      (this.adaptScore ?? Infinity) < ADAPT_BELOW_SCORE
    ) {
      for (let k = 0; k < SUBCARRIER_COUNT; k++)
        base.profile[k] += (norm[k] - base.profile[k]) / ADAPT_FRAMES
      base.rssi += (frame.rssi - base.rssi) / ADAPT_FRAMES
    }
    if (++this.blockCount >= this.options.blockFrames) this.closeBlock(now)
  }

  learn(now: number, x: number, y: number) {
    if (!this.calibrated || this.calibration) return
    const { learnGoMs, learnHoldMs } = this.options
    this.learning = {
      x,
      y,
      holdAt: now + learnGoMs,
      until: now + learnGoMs + learnHoldMs,
      sum: new Float64Array(this.options.coefficients),
      blocks: 0,
      mcsSum: 0,
      mcsN: 0,
    }
  }

  clearAnchors() {
    this.lastLearned = null
    this.anchors = []
    this.curve = []
    this.learning = null
    this.channels.anchor = null
  }

  anchorList() {
    return this.anchors.map(({ id, x, y }) => ({ id, x, y }))
  }

  learningStatus(now: number): LearningStatus | null {
    const l = this.learning
    if (!l) return null
    const hold = now >= l.holdAt
    return {
      x: l.x,
      y: l.y,
      phase: hold ? "hold" : "go",
      remainingMs: Math.max(0, (hold ? l.until : l.holdAt) - now),
    }
  }

  learningCurve() {
    return [...this.curve]
  }

  /** Rozkład pozycji dla bieżącego profilu (także gdy strefa jest pusta: wtedy to tylko podgląd modelu). */
  estimate(): Localization | null {
    if (!this.current || !this.calib) return null
    const c = this.estimateCache
    if (c && c.current === this.current && c.anchors === this.anchors.length)
      return c.value
    const value = localize(
      this.toZ(this.current, this.currentMcs),
      this.anchorsZ(),
      this.options.link
    )
    this.estimateCache = {
      current: this.current,
      anchors: this.anchors.length,
      value,
    }
    return value
  }

  /** Profil w jednostkach szumu, plus zmiana MCS jako dodatkowy wymiar (gdy włączony). */
  private toZ(c: Float64Array, mcs: number | null = null) {
    const z = c.map((v, j) => v / this.calib!.sigma[j])
    const w = this.options.locRateWeight
    const ref = this.calib!.mcs
    if (!w || ref === null) return z
    const unit = this.options.rateMinShift / 2
    return Float64Array.from([...z, (w * ((mcs ?? ref) - ref)) / unit])
  }

  private anchorsZ() {
    return this.anchors.map((a) => ({
      x: a.x,
      y: a.y,
      z: this.toZ(a.c, a.mcs),
    }))
  }

  /** Średni MCS ramek HT z ostatnich rateWindowMs przed `now` (null, gdy brak ramek HT). */
  private rateMean(now = this.lastNow) {
    const w = this.rateWin
    while (w.length && w[0].t <= now - this.options.rateWindowMs) w.shift()
    return w.length ? w.reduce((s, x) => s + x.v, 0) / w.length : null
  }

  /** Odchyłka profilu od pustej strefy w bazie DCT (bez współczynnika stałego, który po normalizacji jest zerowy). */
  private project(norm: Float32Array, base: Baseline) {
    return Float64Array.from(this.basis, (b) => {
      let s = 0
      for (let k = 0; k < SUBCARRIER_COUNT; k++)
        s += b[k] * (norm[k] - base.profile[k])
      return s
    })
  }

  private closeBlock(now: number) {
    const c = this.blockSum.map((s) => s / this.blockCount)
    this.blocks.push({ c, rssi: this.blockRssi / this.blockCount })
    const keep = Math.max(this.options.staticBlocks, this.options.microBlocks)
    if (this.blocks.length > keep) this.blocks.shift()
    this.blockSum.fill(0)
    this.blockRssi = 0
    this.blockCount = 0
    this.updateLearning(c, now)
    if (this.blocks.length < 10) return

    const { staticBlocks, microBlocks, anchorRatio } = this.options
    const calib = this.calib!
    const recent = this.blocks.slice(-staticBlocks)
    const current = meanVector(recent.map((b) => b.c))
    const rssi = recent.reduce((s, b) => s + b.rssi, 0) / recent.length
    this.current = current

    const dEmpty2 = zDistance2(current, null, calib.sigma)
    this.channels.shape = Math.sqrt(dEmpty2) / calib.shape
    this.channels.rssi = Math.abs(rssi) / calib.rssiDb
    // Jednostronny wzrost średniego MCS ponad kalibrację (dopiero po pół okna świeżych danych).
    const m = this.rateMean(now)
    this.currentMcs = m
    this.channels.rate =
      calib.mcs === null
        ? null
        : m === null || now - this.calibratedAt < this.options.rateWindowMs / 2
          ? 0
          : Math.max(0, m - calib.mcs) / calib.rateThr
    this.channels.micro =
      calib.micro && this.blocks.length >= microBlocks / 2
        ? principalEnergy(
            this.blocks.slice(-microBlocks).map((b) => b.c),
            2,
            this.eigenvectors
          ) / calib.micro
        : null
    // Odcisk: bieżący profil dużo bliżej nauczonego punktu niż pustej strefy (i wyraźnie poza szumem).
    if (this.anchors.length) {
      const dAnchor2 = Math.min(
        ...this.anchors.map((a) => zDistance2(current, a.c, calib.sigma))
      )
      const outOfNoise = Math.sqrt(dEmpty2) > 0.5 * calib.shape
      this.channels.anchor = outOfNoise
        ? Math.sqrt((anchorRatio * dEmpty2) / Math.max(dAnchor2, 1e-9))
        : 0
    }
    this.updatePresence()
  }

  private updatePresence() {
    const score = this.score!
    const { enterBlocks, exitBlocks, exitScore } = this.options
    // Ta sama histereza na wyniku z samych kanałów CSI: bramka doganiania dryfu
    const a = this.adaptScore!
    if (a > 1) {
      this.adaptBelow = 0
      if (++this.adaptAbove >= enterBlocks) this.adaptPresent = true
    } else {
      this.adaptAbove = 0
      this.adaptBelow = a < exitScore ? this.adaptBelow + 1 : 0
      if (this.adaptBelow >= exitBlocks) this.adaptPresent = false
    }
    if (score > 1) {
      this.below = 0
      if (++this.above >= enterBlocks) this.present = true
      return
    }
    this.above = 0
    this.below = score < exitScore ? this.below + 1 : 0
    if (this.below >= exitBlocks) this.present = false
  }

  // Odcisk to średnia bloków z fazy stania (nie okna, żeby nie łapać końcówki dojścia).
  private updateLearning(c: Float64Array, now: number) {
    const l = this.learning
    if (!l || now < l.holdAt) return
    for (let j = 0; j < c.length; j++) l.sum[j] += c[j]
    l.blocks++
    if (now < l.until) return
    // Za mało bloków z fazy stania (np. przerwa w danych): odcisk byłby z jednego bloku, więc go nie zapisujemy.
    if (l.blocks < MIN_HOLD_BLOCKS) {
      this.learning = null
      return
    }
    const fingerprint = l.sum.map((v) => v / l.blocks)
    const fpMcs = l.mcsN ? l.mcsSum / l.mcsN : null
    // Krzywa uczenia: gdzie model widział osobę, zanim poznał ten punkt.
    const before = localize(
      this.toZ(fingerprint, fpMcs),
      this.anchorsZ(),
      this.options.link
    )
    this.curve.push(Math.hypot(before.x - l.x, before.y - l.y) / LINK_LENGTH)
    this.lastLearned = { id: this.nextAnchorId, x: l.x, y: l.y, before }
    this.anchors.push({
      id: this.nextAnchorId++,
      x: l.x,
      y: l.y,
      c: fingerprint,
      mcs: fpMcs,
    })
    this.learning = null
  }

  private finishCalibration(now: number) {
    const all = this.calibration!.frames
    this.calibration = null
    const { staticBlocks, microBlocks, staticMargin, microMad, microFloor } =
      this.options

    this.calibrationMotion = slowVarianceRatio(all, this.options.blockFrames)

    // Profil odniesienia na żywo: cała kalibracja. Do szumu i progów liczymy też profile połówek.
    const half = Math.floor(all.length / 2)
    const baselines = baselinesOf(all, MIN_TYPE_FRAMES)
    const firstHalf = baselinesOf(all.slice(0, half), MIN_TYPE_FRAMES / 2)
    const secondHalf = baselinesOf(all.slice(half), MIN_TYPE_FRAMES / 2)

    // W próbie (względem profilu z całej kalibracji): biały szum bloków i rozkład mikroruchu.
    const blocks = this.toBlocks(all, baselines)
    // Poza próbą: każda połowa względem profilu drugiej połowy. Dzięki temu szum okna zawiera dryf kanału
    // z kilku sekund, a nie tylko szum wokół średniej z tych samych danych (to zaniżało próg: pomiar 2026-12-01).
    const windows = [
      ...slidingMeans(
        this.toBlocks(all.slice(0, half), secondHalf),
        staticBlocks
      ),
      ...slidingMeans(this.toBlocks(all.slice(half), firstHalf), staticBlocks),
    ]
    if (windows.length < 10) {
      // Za mało ramek (np. < ~20/s): stara kalibracja nie opisuje już kanału, więc nie udajemy sukcesu.
      this.calibrationFailed = `za mało ramek do kalibracji obecności (${all.length})`
      return
    }

    const sigma = Float64Array.from(
      { length: this.options.coefficients },
      (_, j) =>
        Math.max(
          rms(windows.map((w) => w.c[j])),
          std(blocks.map((b) => b.c[j])) / Math.sqrt(staticBlocks),
          SIGMA_FLOOR.shape
        )
    )
    const sigmaRssi = Math.max(
      rms(windows.map((w) => w.rssi)),
      std(blocks.map((b) => b.rssi)) / Math.sqrt(staticBlocks),
      SIGMA_FLOOR.rssi
    )
    const shape = windows.map((w) => Math.sqrt(zDistance2(w.c, null, sigma)))
    const rssi = windows.map((w) => Math.abs(w.rssi) / sigmaRssi)

    const warm: Float64Array[] = []
    const micro: number[] = []
    for (let i = 0; i + microBlocks <= blocks.length; i++) {
      micro.push(
        principalEnergy(
          blocks.slice(i, i + microBlocks).map((b) => b.c),
          2,
          warm
        )
      )
    }
    let microThreshold: number | null = null
    if (micro.length >= 5) {
      const med = median(micro)
      const mad = median(micro.map((v) => Math.abs(v - med)))
      microThreshold = Math.max(med + microMad * mad, microFloor * med, 1e-6)
    }

    // Średni MCS ramek HT w kalibracji i kwantyl 0,99 jednostronnego wzrostu średniej z przesuwanego okna.
    const ht = all.filter((f) => f.mcs !== null && Number.isFinite(f.mcs))
    let mcsRef: number | null = null
    let rateThr = this.options.rateMinShift
    if (ht.length >= MIN_TYPE_FRAMES) {
      mcsRef = ht.reduce((s, f) => s + f.mcs!, 0) / ht.length
      const shifts: number[] = []
      let lo = 0
      let sum = 0
      for (let i = 0; i < ht.length; i++) {
        sum += ht[i].mcs!
        while (ht[lo].t <= ht[i].t - this.options.rateWindowMs)
          sum -= ht[lo++].mcs!
        if (ht[i].t - ht[0].t >= this.options.rateWindowMs)
          shifts.push(Math.max(0, sum / (i - lo + 1) - mcsRef))
      }
      if (shifts.length)
        rateThr = Math.max(staticMargin * quantile(shifts, 0.99), rateThr)
    }

    this.baselines = baselines
    this.calibratedAt = now
    this.rateWin = []
    this.currentMcs = null
    this.estimateCache = null
    this.calib = {
      mcs: mcsRef,
      rateThr,
      sigma,
      shape: Math.max(quantile(shape, 0.99), 1) * staticMargin,
      rssiDb: Math.max(
        Math.max(quantile(rssi, 0.99), 1) * staticMargin * sigmaRssi,
        MIN_RSSI_THRESHOLD_DB
      ),
      micro: microThreshold,
    }
    this.blocks = []
    this.eigenvectors = []
    this.blockSum.fill(0)
    this.blockRssi = 0
    this.blockCount = 0
    this.above = 0
    this.below = 0
    this.adaptAbove = 0
    this.adaptBelow = 0
    for (const name of Object.keys(this.channels) as PresenceChannel[])
      this.channels[name] = null
  }

  /** Ramki z kalibracji jako bloki jak na żywo (pomija typy bez profilu odniesienia). */
  private toBlocks(
    frames: CalibrationFrame[],
    baselines: Map<string, Baseline>
  ) {
    const usable = frames.filter((f) => baselines.has(f.type))
    const { blockFrames } = this.options
    const blocks: Block[] = []
    for (let i = 0; i + blockFrames <= usable.length; i += blockFrames) {
      const chunk = usable.slice(i, i + blockFrames)
      blocks.push({
        c: meanVector(
          chunk.map((f) => this.project(f.norm, baselines.get(f.type)!))
        ),
        rssi:
          chunk.reduce((s, f) => s + f.rssi - baselines.get(f.type)!.rssi, 0) /
          chunk.length,
      })
    }
    return blocks
  }
}

/** Stosunek wariancji bloków do wariancji białego szumu w blokach, najgorszy po typach ramek (≥ 100 ramek). */
function slowVarianceRatio(frames: CalibrationFrame[], blockFrames: number) {
  const byType = new Map<string, Float32Array[]>()
  for (const f of frames)
    byType.set(f.type, [...(byType.get(f.type) ?? []), f.norm])
  let worst: number | null = null
  for (const rows of byType.values()) {
    if (rows.length < 100) continue
    let white = 0
    let slow = 0
    const blocks = Math.floor(rows.length / blockFrames)
    for (let k = 0; k < SUBCARRIER_COUNT; k++) {
      const diffs = rows.slice(1).map((r, i) => r[k] - rows[i][k])
      white += std(diffs) ** 2 / 2
      const means = Array.from({ length: blocks }, (_, b) => {
        let sum = 0
        for (let i = 0; i < blockFrames; i++)
          sum += rows[b * blockFrames + i][k]
        return sum / blockFrames
      })
      slow += std(means) ** 2
    }
    const ratio = slow / (white / blockFrames)
    worst = Math.max(worst ?? 0, ratio)
  }
  return worst
}

/** Średni profil i RSSI dla każdego typu ramki, który ma co najmniej `minFrames` ramek. */
function baselinesOf(frames: CalibrationFrame[], minFrames: number) {
  const sums = new Map<
    string,
    { profile: Float64Array; rssi: number; n: number }
  >()
  for (const f of frames) {
    const s = sums.get(f.type) ?? {
      profile: new Float64Array(SUBCARRIER_COUNT),
      rssi: 0,
      n: 0,
    }
    for (let k = 0; k < SUBCARRIER_COUNT; k++) s.profile[k] += f.norm[k]
    s.rssi += f.rssi
    s.n++
    sums.set(f.type, s)
  }
  const baselines = new Map<string, Baseline>()
  for (const [type, s] of sums) {
    if (s.n < minFrames) continue
    baselines.set(type, {
      profile: s.profile.map((v) => v / s.n),
      rssi: s.rssi / s.n,
    })
  }
  return baselines
}

/** Średnie z przesuwanego okna `size` bloków. */
function slidingMeans(blocks: Block[], size: number): Block[] {
  const out: Block[] = []
  for (let i = 0; i + size <= blocks.length; i++) {
    const w = blocks.slice(i, i + size)
    out.push({
      c: meanVector(w.map((b) => b.c)),
      rssi: w.reduce((s, b) => s + b.rssi, 0) / size,
    })
  }
  return out
}

function rms(xs: number[]) {
  return Math.sqrt(xs.reduce((s, x) => s + x * x, 0) / xs.length)
}

/** Ortonormalna baza DCT-II: współczynniki 1..count (bez stałej) dla `n` podnośnych. */
function dctBasis(count: number, n: number) {
  return Array.from({ length: count }, (_, j) =>
    Float64Array.from(
      { length: n },
      (_, k) => Math.sqrt(2 / n) * Math.cos((Math.PI * (k + 0.5) * (j + 1)) / n)
    )
  )
}

function meanVector(rows: Float64Array[]) {
  const out = new Float64Array(rows[0].length)
  for (const r of rows)
    for (let j = 0; j < out.length; j++) out[j] += r[j] / rows.length
  return out
}

/** Średni kwadrat różnicy (a − b) w jednostkach szumu; b = null oznacza porównanie z pustą strefą. */
function zDistance2(
  a: Float64Array,
  b: Float64Array | null,
  sigma: Float64Array
) {
  let s = 0
  for (let j = 0; j < a.length; j++)
    s += ((a[j] - (b ? b[j] : 0)) / sigma[j]) ** 2
  return s / a.length
}
