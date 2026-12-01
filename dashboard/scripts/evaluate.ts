// Odtwarza nagranie przez kilka wariantów detektora (ten sam kod co na żywo) i wypisuje wyniki w markdown.
//
//   pnpm eval ../data/recordings/<plik>.jsonl   nagranie z testu w dashboardzie (z etykietami)
//   pnpm eval zrzut.csv                         surowy zrzut z portu: pierwsze 10 s = kalibracja, reszta = pusta strefa
//
// Metryki dla każdego kroku protokołu:
//   alarm %   odsetek ramek z alarmem w fazie pomiaru (ruch: wykrywalność, pusta strefa: fałszywe alarmy)
//   AUC       P(wynik w kroku > wynik w pustej strefie), niezależne od progu: 0,5 = brak rozróżnienia, 1 = idealnie
//   reakcja   czas od sygnału kroku do pierwszego alarmu (ruch) albo do wygaszenia (pusta strefa)

import { readFileSync } from "node:fs"

import {
  DEFAULT_OPTIONS,
  median,
  MotionDetector,
  V1_OPTIONS,
  type DetectorOptions,
} from "../lib/csi/detector"
import { FrameFilter } from "../lib/csi/filter"
import { frameType, parseCsiLine, type CsiFrame } from "../lib/csi/parse"
import { CALIBRATION_LABEL, TRANSITION_LABEL } from "../lib/csi/protocol"

type Sample = { t: number; step: number; label: string; frame: CsiFrame }
type Step = { label: string; title: string }
type Point = {
  t: number
  step: number
  label: string
  score: number
  amp: number
  rssi: number
  alarm: boolean
}

// Na żywo detektor dostaje wszystkie typy ramek; `singleType` = stary filtr zostawiający jeden typ.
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

function load(file: string): { samples: Sample[]; steps: Step[] } {
  const text = readFileSync(file, "utf8")
  if (text.startsWith("{")) {
    const records = text
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
    const meta = records.find((r) => r.type === "meta")
    const samples = records.flatMap((r): Sample[] => {
      const frame = r.line ? parseCsiLine(r.line) : null
      return frame ? [{ t: r.t, step: r.step, label: r.label, frame }] : []
    })
    return { samples, steps: meta.protocol }
  }
  // Surowy zrzut: czas z zegara ESP32 (µs, przekręca się co 2^32 µs).
  let offset = 0
  let prev = 0
  const frames = text.split("\n").flatMap((l) => parseCsiLine(l.trim()) ?? [])
  const samples = frames.map((frame): Sample => {
    if (frame.localTimestamp < prev) offset += 2 ** 32
    prev = frame.localTimestamp
    return {
      t: (frame.localTimestamp + offset) / 1000,
      step: 0,
      label: "",
      frame,
    }
  })
  const t0 = samples[0]?.t ?? 0
  for (const s of samples) {
    const calibration = s.t - t0 < 10_000
    s.step = calibration ? 0 : 1
    s.label = calibration ? CALIBRATION_LABEL : "empty"
  }
  return {
    samples,
    steps: [
      { label: CALIBRATION_LABEL, title: "Kalibracja" },
      { label: "empty", title: "Pusta strefa" },
    ],
  }
}

function replay(
  samples: Sample[],
  options: Partial<DetectorOptions>,
  singleType = false
): Point[] {
  const filter = new FrameFilter(undefined, !singleType)
  const detector = new MotionDetector(options)
  const calibration = samples.filter((s) => s.label === CALIBRATION_LABEL)
  const calStart = calibration[0]?.t
  const calMs = calibration.length
    ? calibration[calibration.length - 1].t - calStart
    : 0
  let calibrated = false
  const points: Point[] = []
  for (const s of samples) {
    if (!calibrated && s.t >= calStart) {
      detector.calibrate(s.t, calMs)
      calibrated = true
    }
    if (filter.classify(s.frame, s.t) !== "accepted") continue
    detector.push(s.frame, s.t)
    points.push({
      t: s.t,
      step: s.step,
      label: s.label,
      score: detector.score ?? 0,
      amp: detector.channelScore("amp") ?? 0,
      rssi: detector.channelScore("rssi") ?? 0,
      alarm: detector.alarm,
    })
  }
  return points
}

/** P(a > b) + 0,5·P(a = b), liczone po rangach. */
function auc(a: number[], b: number[]) {
  if (!a.length || !b.length) return null
  const all = [
    ...a.map((v) => [v, 1] as const),
    ...b.map((v) => [v, 0] as const),
  ].sort((x, y) => x[0] - y[0])
  let rankSum = 0
  for (let i = 0; i < all.length;) {
    let j = i
    while (j < all.length && all[j][0] === all[i][0]) j++
    const rank = (i + j + 1) / 2
    for (let k = i; k < j; k++) if (all[k][1] === 1) rankSum += rank
    i = j
  }
  return (rankSum - (a.length * (a.length + 1)) / 2) / (a.length * b.length)
}

function stepMetrics(
  points: Point[],
  stepIndex: number,
  step: Step,
  pick: (p: Point) => number
) {
  const all = points.filter((p) => p.step === stepIndex)
  const measured = all.filter((p) => p.label === step.label)
  const empty = points.filter((p) => p.label === "empty").map(pick)
  const isEmpty = step.label === "empty"
  const reactionPoint = all.find((p) => (isEmpty ? !p.alarm : p.alarm))
  let events = 0
  measured.forEach((p, i) => {
    if (p.alarm && i > 0 && !measured[i - 1].alarm) events++
  })
  const minutes = measured.length
    ? (measured[measured.length - 1].t - measured[0].t) / 60_000
    : 0
  return {
    alarmPct: measured.length
      ? (100 * measured.filter((p) => p.alarm).length) / measured.length
      : NaN,
    median: measured.length ? median(measured.map(pick)) : NaN,
    auc: isEmpty ? null : auc(measured.map(pick), empty),
    reactionS:
      reactionPoint && all.length ? (reactionPoint.t - all[0].t) / 1000 : null,
    eventsPerMin: minutes > 0 ? events / minutes : 0,
  }
}

const fmt = (x: number | null, digits = 2) =>
  x === null || Number.isNaN(x) ? "—" : x.toFixed(digits)

function main() {
  const file = process.argv[2]
  if (!file)
    throw new Error("podaj plik: pnpm eval <nagranie.jsonl | zrzut.csv>")
  const { samples, steps } = load(file)

  const types = new Map<string, number>()
  for (const s of samples)
    types.set(frameType(s.frame), (types.get(frameType(s.frame)) ?? 0) + 1)
  console.log(`# ${file}\n`)
  console.log(
    `Ramek: ${samples.length} · typy: ${[...types].map(([k, v]) => `${k} ${v}`).join(", ")}\n`
  )

  const scored = steps
    .map((step, i) => ({ step, i }))
    .filter(
      ({ step }) =>
        step.label !== CALIBRATION_LABEL && step.label !== TRANSITION_LABEL
    )

  console.log("## Warianty detektora\n")
  console.log(
    "alarm % czasu (mediana wyniku; AUC vs pusta strefa) · reakcja = czas od sygnału kroku\n"
  )
  console.log(
    `| Wariant | ${scored.map(({ step }) => step.title).join(" | ")} | fałszywe alarmy / min |`
  )
  console.log(`|---|${scored.map(() => "---|").join("")}---|`)
  for (const variant of VARIANTS) {
    const points = replay(samples, variant.options, variant.singleType)
    let falseAlarms = 0
    const cells = scored.map(({ step, i }) => {
      const m = stepMetrics(points, i, step, (p) => p.score)
      if (step.label === "empty") falseAlarms = m.eventsPerMin
      const reaction = m.reactionS === null ? "" : ` · ${fmt(m.reactionS, 1)} s`
      const aucText = m.auc === null ? "" : `; AUC ${fmt(m.auc)}`
      return `${fmt(m.alarmPct, 0)}% (${fmt(m.median)}${aucText})${reaction}`
    })
    console.log(
      `| ${variant.name} | ${cells.join(" | ")} | ${fmt(falseAlarms, 1)} |`
    )
  }

  console.log("\n## Kanały domyślnego detektora (mediana wyniku; AUC)\n")
  const points = replay(samples, DEFAULT_OPTIONS)
  console.log(`| Kanał | ${scored.map(({ step }) => step.title).join(" | ")} |`)
  console.log(`|---|${scored.map(() => "---|").join("")}`)
  for (const [name, pick] of [
    ["kształt (PCA)", (p: Point) => p.amp],
    ["moc (RSSI)", (p: Point) => p.rssi],
  ] as const) {
    const cells = scored.map(({ step, i }) => {
      const m = stepMetrics(points, i, step, pick)
      return `${fmt(m.median)}${m.auc === null ? "" : `; ${fmt(m.auc)}`}`
    })
    console.log(`| ${name} | ${cells.join(" | ")} |`)
  }
}

main()
