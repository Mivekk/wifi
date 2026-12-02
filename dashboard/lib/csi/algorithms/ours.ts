import { MotionDetector, V1_OPTIONS } from "../detector"
import type { CsiFrame } from "../parse"
import { PresenceDetector } from "../presence"
import type { Algorithm, AlgorithmInfo } from "./types"

// Nasze detektory w interfejsie porównania. Nakładka napędza własny obiekt detektora (`driven = false` tylko wtedy,
// gdy ramki podaje mu ktoś inny, jak w wersji na żywo na gałęzi algorytmy-3-plytki).

export const OURS_MOTION: AlgorithmInfo = {
  id: "ours-motion",
  name: "Nasz ruch (PCA + RSSI + faza)",
  kind: "motion",
  source: "własny (lib/csi/detector.ts)",
  license: "MIT",
  summary:
    "Energia 2 składowych głównych znormalizowanej amplitudy i oczyszczonej fazy oraz odchylenie RSSI w oknie 2 s",
}

export const OURS_MOTION_NO_PHASE: AlgorithmInfo = {
  id: "ours-motion-no-phase",
  name: "Nasz ruch bez fazy (PCA + RSSI)",
  kind: "motion",
  source:
    "własny (lib/csi/detector.ts, usePhase: false), wersja sprzed 2026-12-02",
  license: "MIT",
  summary:
    "Energia 2 składowych głównych znormalizowanej amplitudy i odchylenie RSSI w oknie 2 s",
}

export const OURS_MOTION_V1: AlgorithmInfo = {
  id: "ours-motion-v1",
  name: "Nasz ruch v1 (odchylenie amplitudy)",
  kind: "motion",
  source: "własny, pierwsza wersja (V1_OPTIONS w lib/csi/detector.ts)",
  license: "MIT",
  summary: "Średnie odchylenie standardowe podnośnych w oknie 1 s, bez filtra",
}

export const OURS_PRESENCE: AlgorithmInfo = {
  id: "ours-presence",
  name: "Nasza obecność (kształt + faza + RSSI)",
  kind: "presence",
  source: "własny (lib/csi/presence.ts)",
  license: "MIT",
  summary:
    "Odchyłka profilu amplitudy i fazy (DCT) i RSSI od pustej strefy w oknie 3 s, progi z walidacji krzyżowej",
}

export const OURS_PRESENCE_NO_PHASE: AlgorithmInfo = {
  ...OURS_PRESENCE,
  id: "ours-presence-no-phase",
  name: "Nasza obecność bez fazy (kształt + RSSI)",
  source:
    "własny (lib/csi/presence.ts, phaseCoefficients: 0), wersja sprzed 2026-12-02",
  summary:
    "Odchyłka profilu kanału (DCT) i RSSI od pustej strefy w oknie 3 s, progi z walidacji krzyżowej",
}

export class MotionAdapter implements Algorithm {
  constructor(
    readonly info: AlgorithmInfo,
    readonly detector: MotionDetector,
    private readonly driven = true
  ) {}

  calibrate(now: number, durationMs: number) {
    if (this.driven) this.detector.calibrate(now, durationMs)
  }

  push(frame: CsiFrame, now: number) {
    if (this.driven) this.detector.push(frame, now)
  }

  get calibrating() {
    return this.detector.calibrating
  }

  get calibrated() {
    return this.detector.calibrated
  }

  get score() {
    return this.detector.score
  }

  get active() {
    return this.detector.alarm
  }
}

export class PresenceAdapter implements Algorithm {
  constructor(
    readonly detector: PresenceDetector,
    private readonly driven = true,
    readonly info: AlgorithmInfo = OURS_PRESENCE
  ) {}

  calibrate(now: number, durationMs: number) {
    if (this.driven) this.detector.calibrate(now, durationMs)
  }

  push(frame: CsiFrame, now: number) {
    if (this.driven) this.detector.push(frame, now)
  }

  get calibrating() {
    return this.detector.calibrating
  }

  get calibrated() {
    return this.detector.calibrated
  }

  get score() {
    return this.detector.score
  }

  get active() {
    return this.detector.present
  }
}

/**
 * Pierwsza wersja naszego detektora ruchu jako punkt odniesienia (pokazuje, ile dała wersja 2).
 * `rate`: ramek na sekundę (okno 1 s niezależnie od liczby ramek).
 */
export const createMotionV1 = (rate = 50) =>
  new MotionAdapter(
    OURS_MOTION_V1,
    new MotionDetector({
      ...V1_OPTIONS,
      windowBlocks: Math.round((V1_OPTIONS.windowBlocks * rate) / 50),
    })
  )
