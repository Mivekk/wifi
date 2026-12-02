// Odtwarza surowy zapis CSI przez warianty detektora ruchu i detektor obecności
// (ten sam kod co na żywo) i wypisuje wyniki w markdown.
//
//   pnpm eval <plik>
//
// Plik: zrzut czarnej skrzynki z działającego dashboardu (POST /api/dump -> data/dumps/*.log)
// albo surowy zrzut z portu (przy zatrzymanym dashboardzie). Linie inne niż CSI_DATA są pomijane.
// Zapis traktujemy jak pustą strefę: pierwsze CALIBRATION_MS (lib/csi/timing.ts, jak na żywo) to kalibracja, reszta służy do liczenia fałszywych alarmów
// (np. nagranie z zakłóceniami: obce ESP32 na kanale, ruch sieciowy, ludzie w tle).

import { readFileSync } from "node:fs"

import {
  DEFAULT_OPTIONS,
  MotionDetector,
  V1_OPTIONS,
  type DetectorOptions,
} from "../lib/csi/detector"
import { FrameFilter } from "../lib/csi/filter"
import { median, quantile } from "../lib/csi/math"
import { frameType, parseCsiLine, type CsiFrame } from "../lib/csi/parse"
import { PresenceDetector } from "../lib/csi/presence"
import { CALIBRATION_MS } from "../lib/csi/timing"

const VARIANTS: {
  name: string
  options: Partial<DetectorOptions>
  singleType?: boolean
}[] = [
  { name: "v1: std 1 s, wszystkie typy ramek", options: V1_OPTIONS },
  {
    name: "v1: std 1 s, jeden typ ramek",
    options: V1_OPTIONS,
    singleType: true,
  },
  {
    name: "std, filtr 5 ramek, okno 2 s",
    options: { reducer: "std", useRssi: false },
  },
  {
    name: "PCA bez filtra, okno 2 s",
    options: { blockFrames: 1, windowBlocks: 100, useRssi: false },
  },
  { name: "PCA, filtr 5 ramek, okno 2 s", options: { useRssi: false } },
  {
    name: "PCA + RSSI bez odejmowania profilu typu",
    options: { perTypeMean: false },
  },
  { name: "PCA + RSSI (domyślny)", options: DEFAULT_OPTIONS },
]

type Sample = { t: number; frame: CsiFrame }
type Point = { t: number; score: number; on: boolean }

/** Czas z zegara ESP32 (µs, przekręca się co 2^32 µs). */
function load(file: string): Sample[] {
  let offset = 0
  let prev = 0
  return readFileSync(file, "utf8")
    .split("\n")
    .flatMap((l) => parseCsiLine(l.trim()) ?? [])
    .map((frame) => {
      if (frame.localTimestamp < prev) offset += 2 ** 32
      prev = frame.localTimestamp
      return { t: (frame.localTimestamp + offset) / 1000, frame }
    })
}

/** Odtwarza zrzut przez detektor; zwraca punkty po kalibracji. */
function replay(
  samples: Sample[],
  detector: {
    calibrate(now: number, ms: number): void
    push(frame: CsiFrame, now: number): unknown
    score: number | null
  },
  isOn: () => boolean,
  singleType = false
): Point[] {
  const filter = new FrameFilter(undefined, !singleType)
  const t0 = samples[0].t
  detector.calibrate(t0, CALIBRATION_MS)
  const points: Point[] = []
  for (const s of samples) {
    if (filter.classify(s.frame, s.t) !== "accepted") continue
    detector.push(s.frame, s.t)
    if (s.t - t0 > CALIBRATION_MS)
      points.push({ t: s.t, score: detector.score ?? 0, on: isOn() })
  }
  return points
}

function summarize(points: Point[]) {
  const minutes = points.length
    ? (points[points.length - 1].t - points[0].t) / 60_000
    : 0
  let events = 0
  points.forEach((p, i) => {
    if (p.on && i > 0 && !points[i - 1].on) events++
  })
  const scores = points.map((p) => p.score)
  return {
    median: scores.length ? median(scores) : NaN,
    p99: scores.length ? quantile(scores, 0.99) : NaN,
    onPct: points.length
      ? (100 * points.filter((p) => p.on).length) / points.length
      : NaN,
    perMin: minutes > 0 ? events / minutes : 0,
  }
}

const fmt = (x: number, digits = 2) =>
  Number.isNaN(x) ? "—" : x.toFixed(digits)

function main() {
  const file = process.argv[2]
  if (!file) throw new Error("podaj plik: pnpm eval <zrzut.csv>")
  const samples = load(file)
  if (!samples.length) throw new Error("brak linii CSI_DATA w pliku")

  const types = new Map<string, number>()
  for (const s of samples)
    types.set(frameType(s.frame), (types.get(frameType(s.frame)) ?? 0) + 1)
  const seconds = (samples[samples.length - 1].t - samples[0].t) / 1000
  console.log(`# ${file}\n`)
  console.log(
    `Ramek: ${samples.length} w ${seconds.toFixed(0)} s · typy: ${[...types].map(([k, v]) => `${k} ${v}`).join(", ")}`
  )
  console.log(
    `Kalibracja: pierwsze ${CALIBRATION_MS / 1000} s, reszta traktowana jako pusta strefa.\n`
  )

  console.log(
    "| Detektor | mediana wyniku | kwantyl 0,99 | czas z alarmem | fałszywe alarmy / min |"
  )
  console.log("|---|---|---|---|---|")
  for (const variant of VARIANTS) {
    const detector = new MotionDetector(variant.options)
    const s = summarize(
      replay(samples, detector, () => detector.alarm, variant.singleType)
    )
    console.log(
      `| ruch: ${variant.name} | ${fmt(s.median)} | ${fmt(s.p99)} | ${fmt(s.onPct, 1)}% | ${fmt(s.perMin, 1)} |`
    )
  }
  const presence = new PresenceDetector()
  const s = summarize(replay(samples, presence, () => presence.present))
  console.log(
    `| obecność (statyka) | ${fmt(s.median)} | ${fmt(s.p99)} | ${fmt(s.onPct, 1)}% | ${fmt(s.perMin, 1)} |`
  )
}

main()
