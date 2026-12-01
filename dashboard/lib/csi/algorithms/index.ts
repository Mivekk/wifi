import { MotionDetector } from "../detector"
import { PresenceDetector } from "../presence"
import type { Link } from "../zone"
import { RssiStd, WiDetect } from "./baselines"
import { createEspRadar } from "./esp-radar"
import { EspectreBridge, espectreAvailable } from "./espectre-bridge"
import {
  createMotionV1,
  MotionAdapter,
  OURS_MOTION,
  PresenceAdapter,
} from "./ours"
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
const frames = (n: number, rate: number) => Math.max(1, Math.round((n * rate) / 50))

/**
 * Nasze detektory napędzane przez silnik plus algorytmy porównawcze, dla jednego łącza.
 * ESPectre (GPL-3.0) tylko wtedy, gdy jego lokalna kopia jest w vendor/espectre (poza repozytorium).
 */
export function comparisonFor(motion: MotionDetector, presence: PresenceDetector) {
  return [
    new MotionAdapter(OURS_MOTION, motion, false),
    new PresenceAdapter(presence, false),
    ...COMPARISON.flatMap((create) => create(50)),
    ...(espectreAvailable() ? [new EspectreBridge()] : []),
  ]
}

/**
 * Komplet algorytmów z własnymi detektorami (odtwarzanie nagrań). Przy `rate` < 50 ramek/s bloki naszych
 * detektorów mają mniej ramek, ale trwają tyle samo (~100 ms), więc okna 2 s i 3 s się nie zmieniają.
 */
export function allAlgorithms(link: Link, calibrationMs: number, rate = 50) {
  const blockFrames = frames(5, rate)
  return [
    new MotionAdapter(
      OURS_MOTION,
      new MotionDetector({ calibrationMs, blockFrames })
    ),
    new PresenceAdapter(new PresenceDetector({ link, blockFrames })),
    // ESPectre działa w osobnym procesie, więc scripts/compare.ts uruchamia go osobno, na całym nagraniu
    ...COMPARISON.flatMap((create) => create(rate)),
  ]
}
