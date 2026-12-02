// Tempo zmian CSI (lib/csi/activity.ts) na nagraniu z etykietami i w teście syntetycznym źródła okresowego.
//
//   pnpm activity <zrzut.log> [--tx MAC] [--rate 50] [--synthetic] [--variants]
//
// Etykiety z linii #EVENT (jak w scripts/compare.ts): ostatnia kalibracja przed pierwszym punktem kalibruje
// analizator i detektor ruchu (do porównania), każdy punkt to 5 s „dojścia” i 5 s „stania”. Okno analizatora
// (3 s) należy do odcinka, gdy całe w nim leży. --rate: ramek/s nadajnika w nagraniu (siatka czasu analizatora).
// Odcinki:
// - pusto: pozostałe kalibracje z nagrania, odtworzone po kalibracji na tej z punktów (i odwrotnie), czyli dane
//   pustej strefy, których nie widział próg (kalibracja krzyżowa),
// - stanie: 5 s stania w punkcie,
// - dojście: 5 s „dojścia” z protokołu,
// - przejście: od 12 do 18 s po kliknięciu (nie dalej niż do następnego kliknięcia), czyli przejście do następnego
//   punktu. Wybrane po obejrzeniu danych (post hoc): w nagraniu 2026-12-01T16-19-11 ruch zwykle kończy się
//   1–2 s przed kliknięciem i wraca 12–14 s po nim, a w czasie „dojścia” osoba w większości już stoi.
// --synthetic: prawdziwe ramki pustej strefy (z odcinka „pusto”, puszczane tam i z powrotem, więc bez skoków)
// plus syntetyczna ścieżka odbita od obiektu: wentylatora (drgająca długość ścieżki, stała częstotliwość)
// albo idącego człowieka (losowo zmieniana prędkość). Zmiana jest liczona w chwilach prawdziwych ramek.
// --variants: warianty miary energii i pasma, strojone na rundzie 1 (punkty 1–6), sprawdzane na rundzie 2.
// --protocol: nagranie według protokołu z wentylatorem (docs/experiments.md, PROTOCOL niżej): etykiety z harmonogramu
// liczonego od końca ostatniej kalibracji zamiast z punktów mapy.

import { readFileSync } from "node:fs"

import {
  ActivityAnalyzer,
  DEFAULT_ACTIVITY_OPTIONS,
  wavelength,
  type ActivityFeatures,
  type ActivityKind,
  type ActivityOptions,
} from "../lib/csi/activity"
import { MotionDetector } from "../lib/csi/detector"
import { FrameFilter, RETRY_GAP_US } from "../lib/csi/filter"
import { median, normalize as normalizeAmplitude } from "../lib/csi/math"
import { parseCsiLine, SUBCARRIER_COUNT, type CsiFrame } from "../lib/csi/parse"

const GO_MS = 5000
const HOLD_MS = 5000
/** przejście do następnego punktu: od tylu ms po kliknięciu (post hoc, patrz nagłówek) */
const TRANSITION = [12_000, 18_000]
/** nasz nadajnik (firmware/esp32-csi-tool/active_ap/main/main.cc, CSI_TX_MACS) */
const DEFAULT_TX = "1C:8F:57:3B:5F:B8"

const args = process.argv.slice(2)
const file = args.find((a) => !a.startsWith("--") && !/^[\d.]+$/.test(a))
if (!file) {
  console.error(
    "użycie: pnpm activity <zrzut.log> [--tx MAC] [--rate 50] [--synthetic] [--variants] [--protocol]"
  )
  process.exit(1)
}
const opt = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const TX = (opt("--tx") ?? DEFAULT_TX).toUpperCase()
const RATE = Number(opt("--rate") ?? detectRate(file))
const PROTOCOL_MODE = args.includes("--protocol")

/**
 * Protokół nagrania z wentylatorem (docs/experiments.md): odcinki w sekundach od końca ostatniej kalibracji.
 * Pierwsze `PROTOCOL_MARGIN_S` każdego odcinka pomijamy (przejście między czynnościami, dobieganie wentylatora).
 */
const PROTOCOL = [
  { label: "pusto", from: 0, to: 30 },
  { label: "wentylator", from: 30, to: 90 },
  { label: "pusto", from: 90, to: 120 },
  { label: "chód", from: 120, to: 150 },
  { label: "stanie", from: 150, to: 180 },
  { label: "gest w miejscu", from: 180, to: 210 },
  { label: "pusto", from: 210, to: 240 },
  { label: "wentylator", from: 240, to: 270 },
  { label: "wentylator + chód", from: 270, to: 300 },
  { label: "pusto", from: 300, to: 330 },
]
const PROTOCOL_MARGIN_S = 3

/** Ramek/s nadajnika z mediany odstępów znaczników ESP32 (25, 50, 100 albo 200), gdy brak --rate. */
function detectRate(path: string) {
  const ts: number[] = []
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const f = parseCsiLine(line.trim())
    if (f && f.mac === TX) ts.push(f.localTimestamp)
  }
  const gaps = ts
    .slice(1)
    .map((t, i) => t - ts[i])
    .filter((g) => g > 2000 && g < 100_000)
  if (!gaps.length) return 50
  const hz = 1e6 / median(gaps)
  return [25, 50, 100, 200].reduce((a, b) =>
    Math.abs(b - hz) < Math.abs(a - hz) ? b : a
  )
}

type Event = { t: number; event: string; ms?: number; x?: number; y?: number }
type Fr = { t: number; frame: CsiFrame }
type Hop = {
  at: number
  kind: ActivityKind | null
  active: boolean
  score: number
  residual: number
  f: ActivityFeatures
  motion: number
  alarm: boolean
}
type Segment = { label: Label; a: number; b: number; trial: number }
type Label = "pusto" | "stanie" | "dojście" | "przejście"
const LABELS: Label[] = ["pusto", "stanie", "dojście", "przejście"]
const KINDS: ActivityKind[] = ["still", "slow", "fast", "periodic"]
const KIND_NAMES: Record<ActivityKind, string> = {
  still: "bezruch",
  slow: "ruch powolny",
  fast: "ruch szybki",
  periodic: "okresowe",
}

// ---------------------------------------------------------------- wczytanie

function load(path: string) {
  // Zegar ESP32 cofa się po restarcie odbiornika: sklejamy go w jeden ciągły czas (ms), jak compare.ts.
  let offset = 0
  let lastEsp = 0
  const unwrap = (esp: number) => {
    if (esp + 1_000_000 < lastEsp) offset += lastEsp
    lastEsp = esp
    return (esp + offset) / 1000
  }
  const events: Event[] = []
  const frames: Fr[] = []
  const filter = new FrameFilter(
    TX,
    true,
    Math.min(RETRY_GAP_US, 300_000 / RATE)
  )
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line.startsWith("#EVENT")) {
      const e = JSON.parse(line.slice(7))
      if (e.esp != null) events.push({ ...e, t: unwrap(e.esp) })
      continue
    }
    const frame = parseCsiLine(line.trim())
    if (!frame) continue
    const t = unwrap(frame.localTimestamp)
    if (filter.classify(frame, t) === "accepted") frames.push({ t, frame })
  }
  return { events, frames }
}

const { events, frames } = load(file)
const learns = events.filter((e) => e.event === "learn")
const cals = events.filter((e) => e.event === "calibration")
if (!learns.length && !PROTOCOL_MODE)
  throw new Error("brak punktów (zdarzeń learn) w nagraniu")
// Protokół zaczyna się po ostatniej kalibracji; w nagraniu z punktami kalibracja to ostatnia przed pierwszym punktem.
const calMain = PROTOCOL_MODE
  ? cals.at(-1)
  : cals.filter((c) => c.t < learns[0].t).at(-1)
if (!calMain) throw new Error("brak kalibracji przed pierwszym punktem")
const calMs = (c: Event) => c.ms ?? 15_000
const calOthers = cals.filter((c) => c !== calMain)
const between = (a: number, b: number) =>
  frames.filter((f) => f.t >= a && f.t < b)

const segments: Segment[] = learns.flatMap((l, i) => {
  const next = learns[i + 1]?.t ?? Infinity
  return [
    { label: "dojście" as const, a: l.t, b: l.t + GO_MS, trial: i },
    {
      label: "stanie" as const,
      a: l.t + GO_MS,
      b: l.t + GO_MS + HOLD_MS,
      trial: i,
    },
    {
      label: "przejście" as const,
      a: l.t + TRANSITION[0],
      b: Math.min(l.t + TRANSITION[1], next),
      trial: i,
    },
  ]
})

// ---------------------------------------------------------------- odtwarzanie

/** Odtwarza ramki przez analizator i detektor ruchu; kalibracja w pierwszej ramce od `calAt`. */
function replay(
  input: Fr[],
  calAt: number,
  durationMs: number,
  options: Partial<ActivityOptions> = {}
): Hop[] {
  const analyzer = new ActivityAnalyzer({ rate: RATE, ...options })
  const motion = new MotionDetector({
    calibrationMs: durationMs,
    blockFrames: Math.max(1, Math.round((5 * RATE) / 50)),
    typeMeanFrames: Math.max(1, Math.round((500 * RATE) / 50)),
  })
  const hops: Hop[] = []
  let calibrated = false
  let last: ActivityFeatures | null = null
  for (const { t, frame } of input) {
    if (!calibrated && t >= calAt) {
      analyzer.calibrate(t, durationMs)
      motion.calibrate(t, durationMs)
      calibrated = true
    }
    analyzer.push(frame, t)
    motion.push(frame, t)
    const f = analyzer.features
    if (f && f !== last) {
      last = f
      if (analyzer.calibrated && !analyzer.calibrating && motion.calibrated)
        hops.push({
          at: f.at,
          kind: analyzer.kind,
          active: analyzer.active,
          score: analyzer.score ?? 0,
          residual: analyzer.residualScore ?? 0,
          f,
          motion: motion.score ?? 0,
          alarm: motion.alarm,
        })
    }
  }
  return hops
}

/** Ramki `test` po kalibracji na `calib` (przesunięte w czasie za nią, z przerwą 5 s, która zeruje historię). */
function crossReplay(
  calib: Fr[],
  test: Fr[],
  modify?: (f: Fr, i: number) => CsiFrame,
  options: Partial<ActivityOptions> = {}
) {
  const shift = calib.at(-1)!.t + 5000 - test[0].t
  const shifted = test.map((f, i) => ({
    t: f.t + shift,
    frame: modify ? modify({ t: f.t + shift, frame: f.frame }, i) : f.frame,
  }))
  const start = shifted[0].t
  // Kalibracja kończy się na pierwszym kroku po swoim czasie: 0,5 s zapasu, żeby skończyła się na ramkach
  // kalibracyjnych, a nie (po przerwie) zaczęła od nowa na testowych.
  const hops = replay(
    [...calib, ...shifted],
    calib[0].t,
    calib.at(-1)!.t - calib[0].t - 500,
    options
  )
  if (!hops.some((h) => h.at < start))
    throw new Error(
      "kalibracja krzyżowa: kalibracja nie skończyła się przed danymi testowymi"
    )
  return { hops: hops.filter((h) => h.at >= start), start }
}

const windowMs = (options: Partial<ActivityOptions>) =>
  options.windowMs ?? DEFAULT_ACTIVITY_OPTIONS.windowMs

function inSegment(h: Hop, s: { a: number; b: number }, win: number) {
  return h.at - win >= s.a && h.at <= s.b
}

// ---------------------------------------------------------------- metryki

const pct = (x: number) =>
  Number.isFinite(x) ? `${Math.round(100 * x)}%` : "—"
const num = (x: number | null | undefined, d = 2) =>
  x != null && Number.isFinite(x) ? x.toFixed(d) : "—"
const isMotion = (h: Hop) => h.kind !== null && h.kind !== "still"
const isHuman = (h: Hop) => h.kind === "slow" || h.kind === "fast"

function auc(pos: number[], neg: number[]) {
  if (!pos.length || !neg.length) return NaN
  let wins = 0
  for (const p of pos)
    for (const n of neg) wins += p > n ? 1 : p === n ? 0.5 : 0
  return wins / (pos.length * neg.length)
}

type Labeled = Record<Label, Hop[]>

function labelHops(
  hops: Hop[],
  empty: Hop[],
  win: number,
  trials?: (i: number) => boolean
): Labeled {
  const out: Labeled = { pusto: empty, stanie: [], dojście: [], przejście: [] }
  for (const s of segments) {
    if (trials && !trials(s.trial)) continue
    out[s.label].push(...hops.filter((h) => inSegment(h, s, win)))
  }
  return out
}

/** Pusta strefa z kalibracji krzyżowej: każda inna kalibracja po kalibracji głównej i odwrotnie. */
function emptyZone(options: Partial<ActivityOptions> = {}) {
  const main = between(calMain!.t, calMain!.t + calMs(calMain!))
  const out: Hop[] = []
  for (const c of calOthers) {
    const other = between(c.t, c.t + calMs(c))
    if (other.length < 100) continue
    for (const [calib, test] of [
      [main, other],
      [other, main],
    ]) {
      const { hops, start } = crossReplay(calib, test, undefined, options)
      out.push(...hops.filter((h) => h.at - windowMs(options) >= start))
    }
  }
  return out
}

function printConfusion(l: Labeled) {
  console.log(
    `| Odcinek | Okien | ${KINDS.map((k) => KIND_NAMES[k]).join(" | ")} | Detektor ruchu: alarm |`
  )
  console.log(`|---|---|${KINDS.map(() => "---").join("|")}|---|`)
  for (const label of LABELS) {
    const hs = l[label]
    const share = (k: ActivityKind) =>
      hs.length ? hs.filter((h) => h.kind === k).length / hs.length : NaN
    console.log(
      `| ${label} | ${hs.length} | ${KINDS.map((k) => pct(share(k))).join(" | ")} | ${pct(hs.length ? hs.filter((h) => h.alarm).length / hs.length : NaN)} |`
    )
  }
}

function binary(pos: Hop[], neg: Hop[]) {
  const tpr = pos.filter(isMotion).length / pos.length
  const tnr = neg.filter((h) => !isMotion(h)).length / neg.length
  const mtpr = pos.filter((h) => h.alarm).length / pos.length
  const mtnr = neg.filter((h) => !h.alarm).length / neg.length
  return { tpr, tnr, bal: (tpr + tnr) / 2, mtpr, mtnr, mbal: (mtpr + mtnr) / 2 }
}

/** Opóźnienie względem detektora ruchu: pierwsza chwila ruchu po końcu stania, przed następnym kliknięciem. */
function latencies(hops: Hop[]) {
  return learns.flatMap((l, i) => {
    const a = l.t + GO_MS + HOLD_MS
    const b = learns[i + 1]?.t ?? a + 20_000
    const w = hops.filter((h) => h.at >= a && h.at < b)
    const act = w.find(isMotion)?.at
    const mot = w.find((h) => h.alarm)?.at
    return [{ trial: i, act: act ?? null, mot: mot ?? null, a }]
  })
}

// ---------------------------------------------------------------- raport: protokół z wentylatorem

/** Raport nagrania według PROTOCOL: klasy w odcinkach i najważniejsze miary. */
function protocolReport() {
  const hops = replay(frames, calMain!.t, calMs(calMain!))
  const end = calMain!.t + calMs(calMain!)
  const win = windowMs({})
  const lam = wavelength(frames[0]?.frame.channel || 13)
  console.log(`# Tempo zmian CSI, protokół z wentylatorem: ${file}\n`)
  console.log(
    `Ramek od nadajnika ${TX}: ${frames.length}, siatka ${RATE} próbek/s; odcinki od końca kalibracji ` +
      `(${calMs(calMain!) / 1000} s), bez pierwszych ${PROTOCOL_MARGIN_S} s każdego odcinka.\n`
  )
  const byLabel = new Map<string, Hop[]>()
  for (const p of PROTOCOL) {
    const a = end + (p.from + PROTOCOL_MARGIN_S) * 1000
    const b = end + p.to * 1000
    const list = byLabel.get(p.label) ?? []
    list.push(...hops.filter((h) => inSegment(h, { a, b }, win)))
    byLabel.set(p.label, list)
  }
  console.log(
    `| Odcinek | Okien | ${KINDS.map((k) => KIND_NAMES[k]).join(" | ")} | Detektor ruchu: alarm | Tempo (mediana, ruch) | Linia (mediana) |`
  )
  console.log(`|---|---|${KINDS.map(() => "---").join("|")}|---|---|---|`)
  for (const [label, hs] of byLabel) {
    const share = (f: (h: Hop) => boolean) =>
      hs.length ? hs.filter(f).length / hs.length : NaN
    const sp = hs
      .filter(isHuman)
      .map((h) => h.f.speedHz)
      .filter((x): x is number => x != null)
    const lines = hs
      .map((h) => h.f.line?.hz)
      .filter((x): x is number => x != null)
    console.log(
      `| ${label} | ${hs.length} | ${KINDS.map((k) => pct(share((h) => h.kind === k))).join(" | ")} | ` +
        `${pct(share((h) => h.alarm))} | ${sp.length ? `${num(median(sp), 1)} Hz ≈ ${num(median(sp) * lam)} m/s` : "—"} | ` +
        `${lines.length ? `${num(median(lines), 1)} Hz (${pct(lines.length / hs.length)} okien)` : "—"} |`
    )
  }
  const get = (l: string) => byLabel.get(l) ?? []
  const walk = get("chód")
  const stand = get("stanie")
  const b = binary(walk, stand)
  console.log(
    `\nChód vs stanie: tempo zmian ${pct(b.bal)} zbalansowanej trafności (${pct(b.tpr)} / ${pct(b.tnr)}), ` +
      `detektor ruchu ${pct(b.mbal)}.`
  )
  const fan = get("wentylator")
  console.log(
    `Wentylator bez ludzi: „okresowe” ${pct(fan.filter((h) => h.kind === "periodic").length / fan.length)} okien, ` +
      `fałszywy ruch człowieka ${pct(fan.filter(isHuman).length / fan.length)}, alarm detektora ruchu ${pct(fan.filter((h) => h.alarm).length / fan.length)}.`
  )
  for (const p of PROTOCOL.filter((x) => x.label === "wentylator")) {
    const on = end + p.from * 1000
    const first = hops.find((h) => h.at >= on && h.kind === "periodic")
    console.log(
      `  włączenie w ${p.from} s: pierwsza „okresowe” po ${first ? num((first.at - on) / 1000, 1) : "—"} s`
    )
  }
  const quiet = get("pusto")
  console.log(
    `Pusto: ruch w ${pct(quiet.filter(isMotion).length / quiet.length)} okien (detektor ruchu: alarm ${pct(quiet.filter((h) => h.alarm).length / quiet.length)}).`
  )
}

if (PROTOCOL_MODE) {
  protocolReport()
  process.exit(0)
}

// ---------------------------------------------------------------- raport: nagranie

const main = replay(frames, calMain.t, calMs(calMain))
const empty = emptyZone()
const WIN = windowMs({})
const labeled = labelHops(main, empty, WIN)
const seconds = (frames.at(-1)!.t - frames[0].t) / 1000

console.log(`# Tempo zmian CSI: ${file}\n`)
console.log(
  `Ramek od nadajnika ${TX}: ${frames.length} w ${seconds.toFixed(0)} s (${(frames.length / seconds).toFixed(1)}/s), ` +
    `siatka ${RATE} próbek/s, okno ${WIN / 1000} s co 0,25 s, ${DEFAULT_ACTIVITY_OPTIONS.components} składowe PCA. Punktów: ${learns.length}; kalibracja główna ` +
    `${calMs(calMain) / 1000} s, pusta strefa z kalibracji krzyżowej: ${calOthers.length} × 2 kierunki.\n`
)
console.log(
  `## Klasy w odcinkach (macierz pomyłek, okna ${WIN / 1000} s co 0,25 s)\n`
)
printConfusion(labeled)

console.log("\n## Ruch kontra bezruch (okna)\n")
console.log(
  "| Porównanie | Runda | Tempo zmian: ruch w ruchu | Tempo zmian: bezruch w bezruchu | Tempo zmian: zbalansowana trafność | Detektor ruchu: zbalansowana trafność | AUC tempo / detektor |"
)
console.log("|---|---|---|---|---|---|---|")
for (const [name, posLabel, negLabel] of [
  ["przejście vs stanie", "przejście", "stanie"],
  ["dojście (protokół) vs stanie", "dojście", "stanie"],
  ["przejście vs pusto", "przejście", "pusto"],
] as const) {
  for (const [round, filter] of [
    ["1 (punkty 1–6)", (i: number) => i < 6],
    ["2 (punkty 7–12)", (i: number) => i >= 6],
    ["obie", () => true],
  ] as const) {
    const l = labelHops(main, empty, WIN, filter)
    const b = binary(l[posLabel], l[negLabel])
    const a1 = auc(
      l[posLabel].map((h) => h.score),
      l[negLabel].map((h) => h.score)
    )
    const a2 = auc(
      l[posLabel].map((h) => h.motion),
      l[negLabel].map((h) => h.motion)
    )
    console.log(
      `| ${name} | ${round} | ${pct(b.tpr)} | ${pct(b.tnr)} | ${pct(b.bal)} | ${pct(b.mbal)} (${pct(b.mtpr)} / ${pct(b.mtnr)}) | ${num(a1)} / ${num(a2)} |`
    )
  }
}
const quiet = labeled.pusto
console.log(
  `\nPusta strefa (kalibracja krzyżowa, ${quiet.length} okien): tempo zmian zgłasza ruch w ${pct(quiet.filter(isMotion).length / quiet.length)} okien ` +
    `(max wyniku ${num(Math.max(...quiet.map((h) => h.score)))}), detektor ruchu ma alarm w ${pct(quiet.filter((h) => h.alarm).length / quiet.length)} ` +
    `(max ${num(Math.max(...quiet.map((h) => h.motion)))}).`
)

const lat = latencies(main)
const both = lat.filter((x) => x.act !== null && x.mot !== null)
const diffs = both.map((x) => (x.act! - x.mot!) / 1000)
console.log(
  `\nOpóźnienie: po końcu stania tempo zmian zgłasza ruch w ${lat.filter((x) => x.act !== null).length}/${lat.length} przejść, ` +
    `detektor ruchu w ${lat.filter((x) => x.mot !== null).length}/${lat.length}. Gdy oba: tempo zmian względem detektora ruchu ` +
    `mediana ${num(median(diffs), 1)} s (od ${num(Math.min(...diffs), 1)} do ${num(Math.max(...diffs), 1)} s; ujemne = wcześniej).`
)
const fromHold = lat
  .filter((x) => x.act !== null)
  .map((x) => (x.act! - x.a) / 1000)
console.log(
  `Od końca stania do pierwszego ruchu (tempo zmian): mediana ${num(median(fromHold), 1)} s ` +
    `(w tym czas, zanim osoba ruszy; ruch wraca zwykle 2–4 s po końcu stania).`
)

const typeOf = (hs: Hop[]) => {
  const m = hs.filter(isHuman)
  return {
    n: m.length,
    fast: m.filter((h) => h.kind === "fast").length / m.length,
  }
}
const tTr = typeOf(labeled.przejście)
const tSt = typeOf(labeled.stanie)
console.log(
  `\nRodzaj ruchu (okna, w których tempo zmian widzi ruch człowieka): przejście ${pct(tTr.fast)} „szybki” (${tTr.n} okien), ` +
    `stanie ${pct(1 - tSt.fast)} „powolny” (${tSt.n} okien); razem trafność ${pct((tTr.fast * tTr.n + (1 - tSt.fast) * tSt.n) / (tTr.n + tSt.n))}.`
)

const lambda = wavelength(13)
const moving = labeled.przejście.filter(isMotion)
const speeds = moving
  .map((h) => h.f.speedHz)
  .filter((x): x is number => x !== null)
console.log(
  `\nTempo w oknach przejścia z ruchem (${moving.length}): mediana ${num(median(speeds), 1)} Hz ≈ ${num(median(speeds) * lambda)} m/s ` +
    `zmiany długości ścieżki (kwartyle ${num(quantile(speeds, 0.25), 1)}–${num(quantile(speeds, 0.75), 1)} Hz).`
)
const withLine = main.filter((h) => h.f.line)
console.log(
  `Linie okresowe w całym nagraniu: stabilna linia w ${pct(withLine.length / main.length)} kroków` +
    (withLine.length
      ? `, częstotliwości: ${[...new Set(withLine.map((h) => h.f.line!.hz.toFixed(1)))].slice(0, 12).join(", ")} Hz`
      : "") +
    `; klasa „okresowe” w ${pct(main.filter((h) => h.kind === "periodic").length / main.length)} kroków.`
)

function quantile(xs: number[], q: number) {
  if (!xs.length) return NaN
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]
}

// ---------------------------------------------------------------- warianty

if (args.includes("--variants")) {
  const variants: { name: string; options: Partial<ActivityOptions> }[] = [
    {
      name: "domyślny (PCA 3 składowe, nadwyżka nad szum, 0,3–10 Hz, okno 3 s)",
      options: {},
    },
    {
      name: "suma widm wszystkich podnośnych (bez PCA)",
      options: { components: 0 },
    },
    { name: "PCA 1 składowa", options: { components: 1 } },
    { name: "PCA 2 składowe", options: { components: 2 } },
    { name: "PCA 5 składowych", options: { components: 5 } },
    { name: "sama energia (jak detektor ruchu)", options: { measure: "raw" } },
    { name: "energia / szum", options: { measure: "ratio" } },
    { name: "pasmo 0,3–5 Hz", options: { motionBand: [0.3, 5] } },
    { name: "pasmo 1–10 Hz (bez dryfu)", options: { motionBand: [1, 10] } },
    {
      name: "pasmo 2–12 Hz (tylko szybkie zmiany)",
      options: { motionBand: [2, 12] },
    },
    { name: "okno 1 s", options: { windowMs: 1000 } },
    { name: "okno 2 s", options: { windowMs: 2000 } },
    { name: "okno 4 s", options: { windowMs: 4000 } },
  ]
  console.log("\n## Warianty (strojenie: runda 1, sprawdzian: runda 2)\n")
  console.log(
    "| Wariant | R1: przejście vs stanie (zbal.) | R1: AUC | R2: przejście vs stanie (zbal.) | R2: AUC | Pusto: ruch | Pusto: max wyniku | Opóźnienie wzgl. detektora ruchu (mediana) |"
  )
  console.log("|---|---|---|---|---|---|---|---|")
  for (const v of variants) {
    const hops = replay(frames, calMain.t, calMs(calMain), v.options)
    const emp = emptyZone(v.options)
    const w = windowMs(v.options)
    const r1 = labelHops(hops, emp, w, (i) => i < 6)
    const r2 = labelHops(hops, emp, w, (i) => i >= 6)
    const b1 = binary(r1.przejście, r1.stanie)
    const b2 = binary(r2.przejście, r2.stanie)
    console.log(
      `| ${v.name} | ${pct(b1.bal)} | ${num(
        auc(
          r1.przejście.map((h) => h.score),
          r1.stanie.map((h) => h.score)
        )
      )} | ` +
        `${pct(b2.bal)} | ${num(
          auc(
            r2.przejście.map((h) => h.score),
            r2.stanie.map((h) => h.score)
          )
        )} | ` +
        `${pct(emp.filter(isMotion).length / emp.length)} | ${num(Math.max(...emp.map((h) => h.score)))} | ` +
        `${num(
          median(
            latencies(hops)
              .filter((x) => x.act !== null && x.mot !== null)
              .map((x) => (x.act! - x.mot!) / 1000)
          ),
          1
        )} s |`
    )
  }
}

// ---------------------------------------------------------------- test syntetyczny

const normalizeFrame = (f: CsiFrame) => normalizeAmplitude(f.amplitude)

/** Deterministyczny generator liczb losowych (mulberry32). */
function random(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Podnośne amplitudy (−26..−1, +1..+26) jako przesunięcie częstotliwości od środka kanału [Hz]. */
const OFFSETS = Array.from(
  { length: SUBCARRIER_COUNT },
  (_, k) => (k < 26 ? k - 26 : k - 25) * 312_500
)

/**
 * Dodatkowa ścieżka odbita od ruchomego obiektu: |H'_k| = |H_k| · |1 + a·e^{jθ_k}|,
 * θ_k = 2π·f_k·τ + 2π·d/λ: τ = nadmiarowe opóźnienie ścieżki względem kanału (kształt zmiany po podnośnych),
 * d = zmiana długości ścieżki w czasie (ruch obiektu).
 */
function withPath(frame: CsiFrame, a: number, d: number, excessNs: number) {
  if (a === 0) return frame
  const lam = wavelength(frame.channel || 13)
  const amplitude = new Float32Array(SUBCARRIER_COUNT)
  for (let k = 0; k < SUBCARRIER_COUNT; k++) {
    const th =
      2 * Math.PI * OFFSETS[k] * excessNs * 1e-9 + (2 * Math.PI * d) / lam
    amplitude[k] =
      frame.amplitude[k] * Math.hypot(1 + a * Math.cos(th), a * Math.sin(th))
  }
  return { ...frame, amplitude }
}

/**
 * Ramki puszczane tam i z powrotem do długości `ms` (bez skoków profilu na sklejeniach). Odstępy między ramkami
 * są prawdziwe; znaczniki ESP32 przeliczone na nowy czas.
 */
function pingPong(src: Fr[], ms: number): Fr[] {
  const out: Fr[] = []
  let t = 0
  let dir = 1
  let i = 0
  while (t < ms) {
    const next = i + dir
    if (next < 0 || next >= src.length) {
      dir = -dir
      continue
    }
    const gap = Math.abs(src[next].t - src[i].t)
    t += gap
    i = next
    out.push({
      t,
      frame: { ...src[i].frame, localTimestamp: Math.round(t * 1000) },
    })
  }
  return out
}

type Source = {
  name: string
  /** względna amplituda ścieżki i zmiana jej długości [m] w chwili t [s] scenariusza */
  a: (t: number) => number
  d: (t: number) => number
}

/**
 * Wentylator stoi w strefie cały scenariusz (stałe odbicie), a łopatki kręcą się od `on` do `off` s:
 * długość ścieżki drga ±λ/4 (indeks modulacji π/2, więc linie f, 2f, 3f), z rozpędzaniem i hamowaniem przez 2 s
 * (częstotliwość rośnie od 0), więc włączenie nie jest sztucznym skokiem.
 */
function fan(hz: number, a: number, on = 20, off = 60): Source {
  const amp = wavelength(13) / 4
  const ramp = 2
  // faza = 2π ∫ f(t) dt przy f liniowo rosnącym przez `ramp` s, stałym, potem malejącym
  const phase = (t: number) => {
    if (t <= on) return 0
    const up = Math.min(t - on, ramp)
    let cycles = (hz * up * up) / (2 * ramp)
    const steadyEnd = Math.min(t, off)
    if (steadyEnd > on + ramp) cycles += hz * (steadyEnd - on - ramp)
    if (t > off) {
      const down = Math.min(t - off, ramp)
      cycles += hz * down - (hz * down * down) / (2 * ramp)
    }
    return 2 * Math.PI * cycles
  }
  const depth = (t: number) =>
    t <= on || t >= off + ramp
      ? 0
      : Math.min(1, (t - on) / ramp, (off + ramp - t) / ramp)
  return {
    name: `wentylator ${hz} Hz, a = ${a}`,
    a: () => a,
    d: (t) => amp * depth(t) * Math.sin(phase(t)),
  }
}

function walker(
  a: number,
  seed: number,
  durationS: number,
  start: number
): Source {
  // prędkość zmiany ścieżki losowana co 0,6–1,5 s z ±0,1–0,8 m/s (zakręty, zmiany tempa); w nagraniu tempo chodu
  // to mediana 3,1 Hz, czyli ~0,4 m/s zmiany długości ścieżki
  const rnd = random(seed)
  const pieces: { until: number; v: number }[] = []
  for (let t = 0; t < durationS;) {
    const len = 0.6 + 0.9 * rnd()
    const v = (rnd() < 0.5 ? -1 : 1) * (0.1 + 0.7 * rnd())
    t += len
    pieces.push({ until: t, v })
  }
  return {
    name: `człowiek, a = ${a}`,
    // wejście i wyjście z zasięgu w 0,3 s
    a: (ts) => {
      const t = ts - start
      return t < 0 || t > durationS
        ? 0
        : a * Math.min(1, t / 0.3, (durationS - t) / 0.3)
    },
    d: (ts) => {
      const t = ts - start
      let d = 0
      let from = 0
      for (const p of pieces) {
        const to = Math.min(p.until, t)
        if (to > from) d += p.v * (to - from)
        from = p.until
        if (p.until >= t) break
      }
      return d
    },
  }
}

type Scenario = { base: Fr[]; sources: Source[] }

/** Odtwarza scenariusz po kalibracji na kalibracji głównej; zwraca kroki z czasem względem początku scenariusza. */
function runScenario(sc: Scenario, options: Partial<ActivityOptions> = {}) {
  const calib = between(calMain!.t, calMain!.t + calMs(calMain!))
  const t0 = sc.base[0].t
  const { hops, start } = crossReplay(
    calib,
    sc.base,
    (f, i) => {
      const ts = (sc.base[i].t - t0) / 1000
      let frame = f.frame
      sc.sources.forEach((s, j) => {
        frame = withPath(frame, s.a(ts), s.d(ts), 15 + 10 * j)
      })
      return frame
    },
    options
  )
  return hops.map((h) => ({ ...h, ts: (h.at - start) / 1000 }))
}

if (args.includes("--synthetic")) {
  const W = WIN / 1000
  const quietSrc = calOthers.length
    ? between(calOthers[0].t, calOthers[0].t + calMs(calOthers[0]))
    : between(calMain.t, calMain.t + calMs(calMain))
  const base = pingPong(quietSrc, 80_000)
  console.log(
    `\n## Test syntetyczny (prawdziwe ramki pustej strefy, ${(quietSrc.length / ((quietSrc.at(-1)!.t - quietSrc[0].t) / 1000)).toFixed(0)} ramek/s, ` +
      `puszczane tam i z powrotem; kalibracja na kalibracji głównej)\n`
  )
  console.log(
    "Wentylator stoi w strefie przez cały scenariusz (80 s), łopatki kręcą się od 20 do 60 s (rozpędzanie i hamowanie po 2 s). „Stan ustalony” = od 28 s."
  )
  console.log(
    "\n| Źródło | Detektor ruchu: alarm przy wentylatorze | Tempo zmian: okresowe (ustalony) | Tempo zmian: ruch człowieka (ustalony) | Tempo zmian: ruch człowieka (pierwsze 8 s) | Linia: błąd częstotliwości | Pierwsza „okresowe” po włączeniu | Cisza: ruch (tempo / detektor) |"
  )
  console.log("|---|---|---|---|---|---|---|---|")
  const fans = [1, 2.5, 4, 7, 11, 60].flatMap((hz) =>
    [0.1, 0.2, 0.4].map((a) => [hz, a])
  )
  for (const [hz, a] of fans) {
    const src = fan(hz, a)
    const hops = runScenario({ base, sources: [src] })
    const on = hops.filter((h) => h.ts - W >= 20 && h.ts <= 60)
    const steady = on.filter((h) => h.ts >= 28)
    const early = on.filter((h) => h.ts < 28)
    // po zatrzymaniu (60 s + 2 s hamowania) linia znika z okna linii 4 s
    const off = hops.filter(
      (h) => h.ts - W >= 0 && (h.ts <= 20 || h.ts - 4 >= 62)
    )
    const lines = steady
      .map((h) => h.f.line?.hz)
      .filter((x): x is number => x != null)
    const proms = steady
      .map((h) => h.f.line?.prominence)
      .filter((x): x is number => x != null)
    // błąd względem najbliższej harmonicznej (albo aliasu przy próbkowaniu RATE)
    const harmonics = [1, 2, 3].flatMap((m) => {
      const f = (m * hz) % RATE
      return [f, RATE - f]
    })
    const err = lines.map((f) =>
      Math.min(...harmonics.map((h) => Math.abs(f - h)))
    )
    const first = on.find((h) => h.kind === "periodic")
    console.log(
      `| ${src.name} | ${pct(on.filter((h) => h.alarm).length / on.length)} | ${pct(steady.filter((h) => h.kind === "periodic").length / steady.length)} | ` +
        `${pct(steady.filter(isHuman).length / steady.length)} | ${pct(early.filter(isHuman).length / early.length)} | ` +
        `${lines.length ? `${num(median(err))} Hz (linia w ${pct(lines.length / steady.length)} kroków, wyrazistość ${num(median(proms), 0)}×)` : "brak linii"} | ` +
        `${first ? `${num(first.ts - 20, 1)} s` : "—"} | ${pct(off.filter(isMotion).length / off.length)} / ${pct(off.filter((h) => h.alarm).length / off.length)} |`
    )
  }

  // Głośniejszy kanał (np. zakłócenia od obcych ESP32 na naszym kanale): biały szum dodany do amplitud
  // pustej strefy, tak żeby szum ramki był k razy większy niż w kalibracji (szum kalibracji: σ z różnic ramek).
  const sigma = (() => {
    let s2 = 0
    let n = 0
    for (let i = 1; i < quietSrc.length; i++) {
      const a = normalizeFrame(quietSrc[i - 1].frame)
      const b = normalizeFrame(quietSrc[i].frame)
      for (let k = 0; k < SUBCARRIER_COUNT; k++) {
        s2 += (b[k] - a[k]) ** 2
        n++
      }
    }
    return Math.sqrt(s2 / n / 2)
  })()
  console.log(
    `\nGłośniejszy kanał: do ramek pustej strefy dodany biały szum, aż szum ramki jest k× większy (szum w danych σ = ${num(sigma, 3)}).`
  )
  console.log(
    "\n| Szum | Tempo zmian (PCA, nadwyżka nad szum): ruch | bez odejmowania szumu | bez PCA | Detektor ruchu: alarm |"
  )
  console.log("|---|---|---|---|---|")
  for (const k of [1, 1.5, 2, 3]) {
    const rnd = random(7)
    const gauss = () =>
      Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd())
    const add = sigma * Math.sqrt(k * k - 1)
    const noisy = base.map((f) => {
      const amplitude = Float32Array.from(
        f.frame.amplitude,
        (v) => v * Math.max(0, 1 + add * gauss())
      )
      return { t: f.t, frame: { ...f.frame, amplitude } }
    })
    const r = [{}, { measure: "raw" as const }, { components: 0 }].map((o) =>
      runScenario({ base: noisy, sources: [] }, o).filter((h) => h.ts >= 2)
    )
    console.log(
      `| ×${k} | ${r.map((x) => pct(x.filter(isMotion).length / x.length)).join(" | ")} | ${pct(r[0].filter((h) => h.alarm).length / r[0].length)} |`
    )
  }

  console.log(
    "\nCzłowiek (syntetyczny) wchodzi w 20 s na 6 s; opóźnienie od wejścia do pierwszego ruchu."
  )
  console.log(
    "\n| Źródło | Tempo zmian: opóźnienie | Detektor ruchu: opóźnienie | Okna z człowiekiem: ruch człowieka / okresowe | Tempo (mediana) |"
  )
  console.log("|---|---|---|---|---|")
  for (const a of [0.1, 0.2, 0.4]) {
    for (const seed of [1, 2, 3]) {
      const src = walker(a, seed, 6, 20)
      const hops = runScenario({ base, sources: [src] })
      const inside = hops.filter((h) => h.ts - W >= 20 && h.ts <= 26)
      const act = hops.find((h) => h.ts >= 20 && isMotion(h))
      const mot = hops.find((h) => h.ts >= 20 && h.alarm)
      const sp = inside
        .map((h) => h.f.speedHz)
        .filter((x): x is number => x != null)
      console.log(
        `| ${src.name}, przebieg ${seed} | ${act && act.ts < 30 ? `${num(act.ts - 20, 2)} s` : "—"} | ${mot && mot.ts < 30 ? `${num(mot.ts - 20, 2)} s` : "—"} | ` +
          `${pct(inside.filter(isHuman).length / inside.length)} / ${pct(inside.filter((h) => h.kind === "periodic").length / inside.length)} | ${num(median(sp), 1)} Hz |`
      )
    }
  }

  // Wentylator i człowiek naraz: wentylator od początku, człowiek od 30 s.
  console.log(
    "\nWentylator (4 Hz, a = 0,4) kręci się od 5 s, człowiek (a = 0,4, sam wykrywany w 100% okien) od 30 do 36 s: czy człowiek nadal jest widoczny?"
  )
  console.log(
    "\n| Przebieg | Okna z człowiekiem: ruch człowieka | okresowe | bezruch | Okna bez człowieka (po ustaleniu linii): okresowe / ruch człowieka |"
  )
  console.log("|---|---|---|---|---|")
  for (const seed of [1, 2, 3]) {
    const hops = runScenario({
      base,
      sources: [fan(4, 0.4, 5, 80), walker(0.4, seed, 6, 30)],
    })
    const inside = hops.filter((h) => h.ts - W >= 30 && h.ts <= 36)
    const outside = hops.filter(
      (h) => h.ts >= 10 && (h.ts <= 30 || h.ts - W >= 36)
    )
    console.log(
      `| ${seed} | ${pct(inside.filter(isHuman).length / inside.length)} | ${pct(inside.filter((h) => h.kind === "periodic").length / inside.length)} | ` +
        `${pct(inside.filter((h) => h.kind === "still").length / inside.length)} | ` +
        `${pct(outside.filter((h) => h.kind === "periodic").length / outside.length)} / ${pct(outside.filter(isHuman).length / outside.length)} |`
    )
  }

  // Wentylator na prawdziwych przejściach: odcinek od kliknięcia do 18 s po nim, wentylator od początku.
  const real = learns.map((l, i) => {
    const seg = between(
      l.t - 2000,
      Math.min(l.t + TRANSITION[1], learns[i + 1]?.t ?? Infinity)
    )
    if (seg.length < 500) return null
    const sc = (withFan: boolean) =>
      runScenario({ base: seg, sources: withFan ? [fan(4, 0.4, 0, 30)] : [] })
    const pick = (hops: ReturnType<typeof sc>) =>
      hops.filter(
        (h) =>
          h.ts - W >= 2 + TRANSITION[0] / 1000 &&
          h.ts <= 2 + TRANSITION[1] / 1000
      )
    return { without: pick(sc(false)), withFan: pick(sc(true)) }
  })
  const ok = real.filter((x): x is NonNullable<typeof x> => x !== null)
  const w0 = ok.flatMap((x) => x.without)
  const w1 = ok.flatMap((x) => x.withFan)
  console.log(
    `\nPrawdziwe przejścia (${ok.length} punktów, ${w0.length} okien), wentylator 4 Hz (a = 0,4) kręci się od 2 s przed kliknięciem: ruch człowieka bez wentylatora ` +
      `${pct(w0.filter(isHuman).length / w0.length)}, z wentylatorem ${pct(w1.filter(isHuman).length / w1.length)} ` +
      `(okresowe ${pct(w1.filter((h) => h.kind === "periodic").length / w1.length)}).`
  )
}
