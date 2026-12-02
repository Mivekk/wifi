import { MotionDetector } from "../detector"
import { PresenceDetector } from "../presence"
import { RssiStd, WiDetect } from "./baselines"
import { createEspRadar } from "./esp-radar"
import {
  createMotionV1,
  MotionAdapter,
  OURS_MOTION,
  OURS_MOTION_NO_PHASE,
  OURS_PRESENCE_NO_PHASE,
  PresenceAdapter,
} from "./ours"
import { PhasePca } from "./phase"
import { RuViewLite } from "./ruview-lite"
import type { Algorithm } from "./types"

export type { Algorithm, AlgorithmInfo, AlgorithmKind } from "./types"

/**
 * Algorytmy porównawcze uruchamiane obok naszych na każdym łączu (kolejność = kolejność w UI).
 * `rate`: ramek na sekundę na łącze; okna liczone w ramkach są przeskalowane tak, żeby trwały tyle samo.
 */
export const COMPARISON: ((rate: number) => Algorithm | Algorithm[])[] = [
  (rate) => createMotionV1(rate),
  (rate) => new RssiStd(frames(100, rate), frames(5, rate)),
  (rate) => new WiDetect(frames(100, rate), frames(5, rate)),
  // esp-radar liczy okna z czasu ramek, RuView Lite ma stałe 20 ramek (jak w oryginale)
  () => createEspRadar(),
  () => new RuViewLite(),
]

/** Liczba ramek przy `rate` ramek/s odpowiadająca `n` ramkom przy 50 ramkach/s (co najmniej 1). */
const frames = (n: number, rate: number) =>
  Math.max(1, Math.round((n * rate) / 50))

/**
 * Komplet algorytmów z własnymi detektorami (odtwarzanie nagrań). Przy `rate` < 50 ramek/s bloki naszych
 * detektorów mają mniej ramek, ale trwają tyle samo (~100 ms), więc okna 2 s i 3 s się nie zmieniają.
 */
export function allAlgorithms(calibrationMs: number, rate = 50) {
  const blockFrames = frames(5, rate)
  return [
    new MotionAdapter(
      OURS_MOTION,
      new MotionDetector({ calibrationMs, blockFrames })
    ),
    new PresenceAdapter(new PresenceDetector({ blockFrames })),
    new PresenceAdapter(
      new PresenceDetector({ blockFrames, phaseCoefficients: 0 }),
      true,
      OURS_PRESENCE_NO_PHASE
    ),
    new PhasePca(blockFrames),
    new MotionAdapter(
      OURS_MOTION_NO_PHASE,
      new MotionDetector({ calibrationMs, blockFrames, usePhase: false })
    ),
    // ESPectre działa w osobnym procesie, więc scripts/compare.ts uruchamia go osobno, na całym nagraniu
    ...COMPARISON.flatMap((create) => create(rate)),
  ]
}
