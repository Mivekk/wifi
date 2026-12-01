import type { CsiFrame } from "../parse"
import type { Algorithm, AlgorithmInfo } from "./types"

// Przeniesienie algorytmu esp-radar firmy Espressif (repozytorium esp-csi, components/esp-radar w wersji 0.3.0:
// esp_radar.c, pca.c, utils.c, commit cc30738; SPDX-FileCopyrightText: 2025 Espressif Systems (Shanghai) CO LTD,
// licencja Apache-2.0, tekst w esp-radar.LICENSE obok) oraz reguły decyzji z przykładu
// examples/esp-radar/console_test/main/app_main.c (v0.2.1). Nowsze wersje mają obliczenia tylko w bibliotece binarnej.
//
// Zmiany względem oryginału (Apache-2.0 §4b):
// - TypeScript i liczby double zamiast float;
// - okno 400 ms co 200 ms liczone z czasu ramek (oryginał: 40 ramek przy domyślnych 100 pkt/s, u nas 50 pkt/s = 20 ramek);
// - kalibracja („trening”) zaczyna się od pustej listy wzorców (oryginał dokłada je do poprzednich);
// - bufory decyzji (25 wartości) są liczone tylko z wartości już obecnych, a nie z zer startowych.
//
// Działanie: z każdego okna 400 ms powstaje profil 13 podnośnych (dominujący wektor własny macierzy Grama ramek okna,
// bez centrowania, czyli praktycznie średni kształt kanału).
// - jitter (ruch) = 1 − max |korelacja Pearsona| z 3 poprzednimi profilami;
// - wander (obecność) = 1 − max |korelacja| z wzorcami pustej strefy zebranymi w kalibracji.

/** sub_carrier_step_size: co 4. podnośna z 52 (−26…−1, +1…+26), czyli 13 wartości */
const SUBCARRIER_STEP = 4
/** csi_handle_time [ms]: okno 2 × 200 ms, przesuwane o połowę, przerwa > 100 ms zaczyna okno od nowa */
const HANDLE_MS = 200
/** pca_window_size: profil porównywany z 3 poprzednimi */
const PCA_WINDOW = 4
/** CSI_CORR_NUM, CSI_CORR_THRESHOLD, RADAR_OUTLIERS_THRESHOLD z esp_radar.c */
const CORR_NUM = 10
const CORR_THRESHOLD = 0.998
const OUTLIERS_THRESHOLD = 0.005
/** RADAR_BUFF_MAX_LEN, predict_buff_size, predict_outliers_number, czułości z console_test */
const DECISION_BUFF = 25
const RECENT = 5
const OUTLIERS_NUMBER = 2
const SOMEONE_SENSITIVITY = 0.15
const MOVE_SENSITIVITY = 0.2
const MOVE_MIN_JITTER = 0.0002
/** ITRS_MAX, PRECISION z pca.c */
const ITERATIONS = 30
const PRECISION = 1e-4
/** wynik reguły względnej przy medianie 0 (oryginał: warunek zawsze spełniony) */
const SCORE_CAP = 10

export const ESP_RADAR_JITTER: AlgorithmInfo = {
  id: "esp-radar-jitter",
  name: "esp-radar: waveform_jitter",
  kind: "motion",
  source: "https://github.com/espressif/esp-csi (esp-radar 0.3.0)",
  license: "Apache-2.0",
  summary:
    "1 − korelacja profilu podnośnych (okno 400 ms) z 3 poprzednimi; ruch, gdy 2 z 5 ostatnich wartości > 5× próg lub > 5× mediana",
}

export const ESP_RADAR_WANDER: AlgorithmInfo = {
  id: "esp-radar-wander",
  name: "esp-radar: waveform_wander",
  kind: "presence",
  source: "https://github.com/espressif/esp-csi (esp-radar 0.3.0)",
  license: "Apache-2.0",
  summary:
    "1 − korelacja profilu podnośnych z wzorcami pustej strefy; obecność, gdy średnia 13 najmniejszych z 25 wartości × 0,15 > próg",
}

type Frame = { t: number; amp: Float64Array }

class EspRadarCore {
  wander = 0
  jitter = 0
  wanderThreshold: number | null = null
  jitterThreshold: number | null = null
  /** wyniki reguł decyzji względem progów (1 = próg); null przed kalibracją */
  someoneScore: number | null = null
  moveScore: number | null = null
  someone = false
  move = false

  private window: Frame[] = []
  private lastT: number | null = null
  private profiles: Float64Array[] = []
  private profileCount = 0
  private templates: Float64Array[] = []
  private training: {
    until: number
    durationMs: number
    jitterRing: number[]
    staticCorr: number
    noneSum: number
    noneCount: number
  } | null = null
  /** s_waveform_wander_last: ostatnia korelacja z wzorcami w treningu */
  private wanderLast = 0
  private wanderBuff: number[] = []
  private jitterBuff: number[] = []

  get calibrating() {
    return this.training !== null
  }

  calibrate(now: number, durationMs: number) {
    this.templates = []
    this.training = {
      until: now + durationMs,
      durationMs,
      jitterRing: [],
      staticCorr: 1,
      noneSum: 0,
      noneCount: 0,
    }
    this.wanderLast = 0
    this.profileCount = 0
  }

  push(frame: CsiFrame, now: number) {
    const amp = new Float64Array(
      Math.ceil(frame.amplitude.length / SUBCARRIER_STEP)
    )
    for (let i = 0, k = 0; i < frame.amplitude.length; i += SUBCARRIER_STEP)
      amp[k++] = frame.amplitude[i]
    const ready = this.addToWindow({ t: now, amp })
    if (ready) this.onWindow(ready)
    if (this.training && now >= this.training.until) this.stopTraining()
  }

  /** csi_window_update: zwraca ramki okna do policzenia profilu albo null */
  private addToWindow(frame: Frame): Frame[] | null {
    const last = this.lastT
    this.lastT = frame.t
    const handleWindow = this.handleWindow()
    let ready: Frame[] | null = null
    const n = this.window.length
    if (last !== null && (frame.t < last || frame.t - last > HANDLE_MS / 2)) {
      // przerwa w ramkach: okno do tej chwili (jeśli dość ramek), a nowe zaczyna się od tej ramki
      if (n > handleWindow / 3) ready = this.window.slice()
      this.window = []
    } else if (
      n &&
      (frame.t - this.window[0].t >= 2 * HANDLE_MS || n >= handleWindow)
    ) {
      if (n < handleWindow / 3) this.window = []
      else {
        ready = this.window.slice()
        this.window.splice(0, Math.floor(n / 2))
      }
    }
    this.window.push(frame)
    return ready
  }

  /** handle_window = csi_handle_time / odstęp ramek × 2 (odstęp z ostatnich ramek, domyślnie 20 ms) */
  private handleWindow() {
    const w = this.window
    const interval =
      w.length >= 2 ? (w[w.length - 1].t - w[0].t) / (w.length - 1) : 20
    return Math.max(
      PCA_WINDOW,
      Math.round(HANDLE_MS / Math.max(interval, 1)) * 2
    )
  }

  private onWindow(frames: Frame[]) {
    const profile = principalProfile(frames.map((f) => f.amp))
    if (!profile) return
    this.profiles[this.profileCount % PCA_WINDOW] = profile
    this.profileCount++

    // csi_detection_update_waveform_metrics: korelacje (1 = brak zmiany) do przeliczenia na 1 − korelacja
    let jitterCorr = 1
    if (this.profileCount >= PCA_WINDOW) {
      jitterCorr = 0
      for (let i = 0; i < PCA_WINDOW - 1; i++) {
        const prev = this.profiles[(this.profileCount - 2 - i) % PCA_WINDOW]
        jitterCorr = Math.max(jitterCorr, Math.abs(corr(profile, prev)))
      }
    }
    // csi_detection_compute_wander
    let wanderCorr = 1
    if (this.training || this.templates.length) {
      wanderCorr = this.templates.length ? 0 : 1
      for (const t of this.templates)
        wanderCorr = Math.max(wanderCorr, Math.abs(corr(t, profile)))
      if (this.training && !this.templates.length) wanderCorr = 1
    }
    if (this.training && this.profileCount >= 2)
      wanderCorr = this.collectSample(jitterCorr, wanderCorr)

    this.wander = 1 - wanderCorr
    this.jitter = 1 - jitterCorr
    this.decide()
  }

  /** csi_training_collect_sample: zwraca korelację wander po ewentualnym dodaniu wzorca */
  private collectSample(jitterCorr: number, wanderCorr: number) {
    const tr = this.training!
    tr.jitterRing.push(jitterCorr)
    if (tr.jitterRing.length > 3) tr.jitterRing.shift()
    if (tr.jitterRing.length < 3) return wanderCorr
    const [first, second, third] = tr.jitterRing
    // pojedynczy spadek korelacji (skok jittera) w kalibracji pomijamy
    if (
      first - second > OUTLIERS_THRESHOLD &&
      third - second > OUTLIERS_THRESHOLD
    )
      return wanderCorr
    if (tr.staticCorr > jitterCorr) tr.staticCorr = second
    let current = wanderCorr
    if (this.wanderLast < CORR_THRESHOLD) {
      // poprzedni profil słabo pasował do wzorców: zostaje nowym wzorcem (pierścień 10)
      const prev =
        this.profiles[(this.profileCount + PCA_WINDOW - 2) % PCA_WINDOW]
      if (prev) {
        if (this.templates.length >= CORR_NUM) this.templates.shift()
        this.templates.push(prev)
        current = 1
      }
    } else if (this.wanderLast < 0.99999) {
      tr.noneSum += this.wanderLast
      tr.noneCount++
    }
    this.wanderLast = current
    return current
  }

  /** esp_radar_train_stop: wander_threshold = średni wander tła, jitter_threshold = 1 − najniższa korelacja */
  private stopTraining() {
    const tr = this.training!
    this.training = null
    if (!this.templates.length || tr.noneCount === 0) return // oryginał: ESP_ERR_INVALID_STATE
    this.wanderThreshold = 1 - tr.noneSum / tr.noneCount
    this.jitterThreshold = 1 - tr.staticCorr
  }

  /** wifi_radar_cb z console_test: trimmean / mediana z 25 ostatnich i głosowanie 2 z 5 dla ruchu */
  private decide() {
    this.wanderBuff.push(this.wander)
    this.jitterBuff.push(this.jitter)
    if (this.wanderBuff.length > DECISION_BUFF) this.wanderBuff.shift()
    if (this.jitterBuff.length > DECISION_BUFF) this.jitterBuff.shift()
    if (
      this.wanderBuff.length < RECENT ||
      this.wanderThreshold === null ||
      this.jitterThreshold === null
    )
      return
    const sortedWander = [...this.wanderBuff].sort((a, b) => a - b)
    const keep = Math.floor(sortedWander.length * 0.5 + 0.5)
    const wanderAvg =
      sortedWander.slice(0, keep).reduce((s, v) => s + v, 0) / keep
    const sortedJitter = [...this.jitterBuff].sort((a, b) => a - b)
    const jitterMed = sortedJitter[Math.floor(sortedJitter.length / 2)]
    // someone: wander_avg · 0,15 > próg
    this.someoneScore =
      this.wanderThreshold > 0
        ? (wanderAvg * SOMEONE_SENSITIVITY) / this.wanderThreshold
        : wanderAvg > 0
          ? SCORE_CAP
          : 0
    this.someone = this.someoneScore > 1
    // move: co najmniej 2 z 5 ostatnich: j·0,2 > próg albo (j·0,2 > mediana i j > 0,0002)
    const scores = this.jitterBuff.slice(-RECENT).map((j) => {
      const absolute =
        this.jitterThreshold! > 0
          ? (j * MOVE_SENSITIVITY) / this.jitterThreshold!
          : j > 0
            ? SCORE_CAP
            : 0
      const relative =
        j > MOVE_MIN_JITTER
          ? jitterMed > 0
            ? (j * MOVE_SENSITIVITY) / jitterMed
            : SCORE_CAP
          : 0
      return Math.min(SCORE_CAP, Math.max(absolute, relative))
    })
    scores.sort((a, b) => b - a)
    this.moveScore = scores[OUTLIERS_NUMBER - 1] ?? 0
    this.move = this.moveScore > 1
  }
}

/**
 * pca() z pca.c: macierz Grama ramek okna (bez centrowania, dzielona przez liczbę podnośnych × ramek),
 * metoda potęgowa od wektora jedynek z normalizacją przez największy element, profil = A·v / n.
 * Brak zbieżności w 30 iteracjach = okno pomijane (jak w oryginale).
 */
function principalProfile(rows: Float64Array[]): Float64Array | null {
  const n = rows.length
  const cols = rows[0]?.length ?? 0
  if (!n || !cols) return null
  const cov = Array.from({ length: n }, () => new Float64Array(n))
  for (let i = 0; i < n; i++)
    for (let j = 0; j <= i; j++) {
      let s = 0
      for (let k = 0; k < cols; k++) s += rows[i][k] * rows[j][k]
      cov[i][j] = cov[j][i] = s / (cols * n)
    }
  let v = new Float64Array(n).fill(1)
  let value = 1
  let last = 0
  let iter = 0
  for (; Math.abs(value - last) > PRECISION && iter < ITERATIONS; iter++) {
    last = value
    value = 0
    const u = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) u[i] += cov[i][j] * v[j]
      if (u[i] > value) value = u[i]
    }
    if (value <= 0) return null
    v = u.map((x) => x / value)
  }
  if (iter === ITERATIONS) return null
  const out = new Float64Array(cols)
  for (let k = 0; k < cols; k++) {
    for (let j = 0; j < n; j++) out[k] += rows[j][k] * v[j]
    out[k] /= n
  }
  return out
}

/** corr() z utils.c: współczynnik korelacji Pearsona */
function corr(a: Float64Array, b: Float64Array) {
  let ma = 0
  let mb = 0
  for (let i = 0; i < a.length; i++) {
    ma += a[i] / a.length
    mb += b[i] / b.length
  }
  let cov = 0
  let va = 0
  let vb = 0
  for (let i = 0; i < a.length; i++) {
    cov += (a[i] - ma) * (b[i] - mb)
    va += (a[i] - ma) ** 2
    vb += (b[i] - mb) ** 2
  }
  return va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : 0
}

/** Ruch i obecność z jednego rdzenia esp-radar (jak w oryginale: jeden potok daje obie wartości). */
export function createEspRadar(): Algorithm[] {
  const core = new EspRadarCore()
  const face = (
    info: AlgorithmInfo,
    drives: boolean,
    score: () => number | null,
    active: () => boolean,
    threshold: () => number | null
  ): Algorithm => ({
    info,
    calibrate: (now, ms) => drives && core.calibrate(now, ms),
    push: (frame, now) => drives && core.push(frame, now),
    get calibrating() {
      return core.calibrating
    },
    get calibrated() {
      return threshold() !== null
    },
    get score() {
      return score()
    },
    get active() {
      return active()
    },
  })
  return [
    face(
      ESP_RADAR_JITTER,
      true,
      () => core.moveScore,
      () => core.move,
      () => core.jitterThreshold
    ),
    face(
      ESP_RADAR_WANDER,
      false,
      () => core.someoneScore,
      () => core.someone,
      () => core.wanderThreshold
    ),
  ]
}
