// Porównanie algorytmów na nagraniu z etykietami (zrzut czarnej skrzynki z dashboardu).
//
//   pnpm compare <plik.log> [--quiet-after-cal 8] [--quiet-end 14:30] [--points] [--decimate N] [--tx MAC,MAC]
//
// Etykiety z linii #EVENT: ostatnia kalibracja przed pierwszym punktem; każdy punkt (kliknięcie mapy) to
// 5 s dojścia ("go", ruch) i 5 s stania ("hold", obecność). Cisza (bez nikogo w strefie) to odcinki podane opcjami:
// --quiet-after-cal S: S sekund tuż po kalibracji, --quiet-end A:B: od A do B sekund po końcu ostatniego stania.
// Wszystkie algorytmy (lib/csi/algorithms) dostają te same ramki (filtr ramek per nadajnik, czas z zegara ESP32).
// Dashboard ich nie używa: to narzędzie offline do porównań (wersja z wynikami na żywo: gałąź algorytmy-3-plytki).
// --tx: MAC-i nadajników (domyślnie nasz jedyny nadajnik); przy kilku wynik w chwili t = maksimum po łączach,
// próbkowany co 100 ms.
// --decimate N: co N-ta ramka każdego łącza (50/N ramek/s), z oknami algorytmów przeskalowanymi do tego samego czasu:
// pokazuje, ile dają ramki ponad to, co dopuszcza fair play.

import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"

import { allAlgorithms, type Algorithm } from "../lib/csi/algorithms"
import {
  ESPECTRE_CONFIG,
  ESPECTRE_MVS,
  ESPECTRE_WORKER,
  espectreAvailable,
} from "../lib/csi/algorithms/espectre-bridge"
import { FrameFilter } from "../lib/csi/filter"
import { parseCsiLine } from "../lib/csi/parse"
import { CALIBRATION_MS } from "../lib/csi/timing"
const GO_MS = 5000
const HOLD_MS = 5000
const SAMPLE_MS = 100

const args = process.argv.slice(2)
const file = args.find((a) => !a.startsWith("--"))
if (!file) {
  console.error(
    "użycie: pnpm compare <plik.log> [--quiet-after-cal S] [--quiet-end A:B] [--points]"
  )
  process.exit(1)
}
const opt = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const quietAfterCal = Number(opt("--quiet-after-cal") ?? 8)
const quietEnd = opt("--quiet-end")?.split(":").map(Number)
const showPoints = args.includes("--points")
const decimate = Number(opt("--decimate") ?? 1)
/** --espectre '{"window":50}': parametry procesu ESPectre (strojenie), domyślnie wartości ESPectre 2.8.0 */
const espectreConfig = opt("--espectre")

type Event = { t: number; event: string; x?: number; y?: number }
type Sample = { t: number; scores: (number | null)[]; active: boolean[] }

/** nasz nadajnik (firmware/esp32-csi-tool/active_ap/main/main.cc, CSI_TX_MACS) */
const DEFAULT_TX = "1C:8F:57:3B:5F:B8"
const txMacs = (opt("--tx") ?? DEFAULT_TX).toUpperCase().split(",")

const links = txMacs.map((mac, i) => ({
  link: { name: txMacs.length > 1 ? `nadajnik ${i + 1}` : "nadajnik", mac },
  filter: new FrameFilter(mac, true),
  algorithms: allAlgorithms(CALIBRATION_MS, 50 / decimate),
  frames: 0,
  seen: 0,
  /** ramki podane algorytmom (do osobnego przebiegu ESPectre) */
  raw: [] as { t: number; raw: Int8Array }[],
}))
const infos = links[0].algorithms.map((a) => a.info)

// Zegar ESP32 cofa się po restarcie odbiornika: sklejamy go w jeden ciągły czas (ms).
let offset = 0
let lastEsp = 0
const unwrap = (esp: number) => {
  if (esp + 1_000_000 < lastEsp) offset += lastEsp
  lastEsp = esp
  return (esp + offset) / 1000
}

// Najpierw zdarzenia (do etykiet), potem odtwarzanie z kalibracją w chwili zdarzenia.
const lines = readFileSync(file, "utf8").split("\n")
const events: Event[] = []
for (const line of lines) {
  if (line.startsWith("#EVENT")) {
    const e = JSON.parse(line.slice(7))
    if (e.esp != null) events.push({ ...e, t: unwrap(e.esp) })
    continue
  }
  const f = parseCsiLine(line.trim())
  if (f) unwrap(f.localTimestamp)
}
const learns = events.filter((e) => e.event === "learn")
if (!learns.length) throw new Error("brak punktów (zdarzeń learn) w nagraniu")
const cal = events
  .filter((e) => e.event === "calibration" && e.t < learns[0].t)
  .at(-1)
if (!cal) throw new Error("brak kalibracji przed pierwszym punktem")
const calEnd = cal.t + CALIBRATION_MS
const lastEnd = learns.at(-1)!.t + GO_MS + HOLD_MS
const quiet = [
  { start: calEnd, end: Math.min(calEnd + quietAfterCal * 1000, learns[0].t) },
  ...(quietEnd
    ? [
        {
          start: lastEnd + quietEnd[0] * 1000,
          end: lastEnd + quietEnd[1] * 1000,
        },
      ]
    : []),
]

offset = 0
lastEsp = 0
const samples: Sample[] = []
let nextSample = 0
let calibrated = false
for (const line of lines) {
  if (line.startsWith("#EVENT")) {
    const e = JSON.parse(line.slice(7))
    if (e.esp != null) unwrap(e.esp)
    continue
  }
  const frame = parseCsiLine(line.trim())
  if (!frame) continue
  const t = unwrap(frame.localTimestamp)
  if (!calibrated && t >= cal.t) {
    for (const l of links)
      for (const a of l.algorithms) a.calibrate(t, CALIBRATION_MS)
    calibrated = true
  }
  const l = links.find((x) => x.link.mac === frame.mac)
  if (!l || l.filter.classify(frame, t) !== "accepted") continue
  if (l.seen++ % decimate) continue
  l.frames++
  l.raw.push({ t, raw: frame.raw })
  for (const a of l.algorithms) a.push(frame, t)
  if (calibrated && t >= nextSample) {
    nextSample = t + SAMPLE_MS
    const live = links.filter((x) => x.frames > 0)
    samples.push({
      t,
      scores: infos.map((_, i) => fused(live.map((x) => x.algorithms[i]))),
      active: infos.map((_, i) => live.some((x) => x.algorithms[i].active)),
    })
  }
}

// ESPectre (GPL-3.0, lokalna kopia w vendor/espectre): oryginalny kod w osobnym procesie, na wszystkich ramkach łącza
// naraz, z kalibracją w tych samych chwilach co pozostałe algorytmy. Wynik w chwili t = ostatnia ocena ESPectre ≤ t.
if (espectreAvailable()) {
  const tracks = links.map((l) => {
    if (!l.raw.length) return []
    const start = l.raw.findIndex((f) => f.t >= cal.t)
    const end = l.raw.findIndex((f) => f.t >= calEnd)
    const input: string[] = []
    l.raw.forEach((f, i) => {
      if (i === start) input.push(JSON.stringify({ op: "calibrate_start" }))
      input.push(JSON.stringify({ op: "frame", csi: Array.from(f.raw) }))
      if (i === end) input.push(JSON.stringify({ op: "calibrate_end" }))
    })
    const out = spawnSync(
      "python3",
      [
        "-I",
        ESPECTRE_WORKER,
        espectreConfig ?? JSON.stringify(ESPECTRE_CONFIG),
      ],
      {
        input: input.join("\n") + "\n",
        encoding: "utf8",
        maxBuffer: 1 << 30,
      }
    )
    if (out.status !== 0) throw new Error(`ESPectre: ${out.stderr}`)
    const evals: { t: number; score: number; motion: boolean }[] = []
    for (const line of out.stdout.split("\n")) {
      if (!line) continue
      const m = JSON.parse(line)
      if ("calibrated" in m)
        console.log(
          `ESPectre ${l.link.name}: kalibracja ${m.calibrated ? `udana, podnośne ${m.band.join(",")}, próg ${m.thr.toExponential(2)}` : "nieudana"}`
        )
      else
        evals.push({
          t: l.raw[m.seq - 1].t,
          score: m.mv / m.thr,
          motion: m.motion,
        })
    }
    return evals
  })
  infos.push(
    espectreConfig
      ? { ...ESPECTRE_MVS, name: `ESPectre ${espectreConfig}` }
      : ESPECTRE_MVS
  )
  const cursor = tracks.map(() => -1)
  for (const s of samples) {
    let best: number | null = null
    let any = false
    tracks.forEach((tr, j) => {
      while (cursor[j] + 1 < tr.length && tr[cursor[j] + 1].t <= s.t)
        cursor[j]++
      const e = tr[cursor[j]]
      if (!e) return
      best = Math.max(best ?? -Infinity, e.score)
      any ||= e.motion
    })
    s.scores.push(best)
    s.active.push(any)
  }
}

// Głosowanie algorytmów ruchu (wyniki są względem progów, więc porównywalne): „którykolwiek” = największy wynik,
// „2 z N” = drugi największy (próg przekroczony przez co najmniej dwa algorytmy).
const motionIdx = infos.flatMap((info, i) =>
  info.kind === "motion" ? [i] : []
)
const majority = Math.floor(motionIdx.length / 2) + 1
for (const [name, k] of [
  ["Głosowanie: którykolwiek algorytm ruchu", 1],
  ["Głosowanie: 2 algorytmy ruchu", 2],
  [`Głos większości: ${majority} z ${motionIdx.length}`, majority],
] as const) {
  infos.push({
    id: `vote-${k}`,
    name,
    kind: "motion",
    source: "",
    license: "",
    summary: "",
  })
  for (const s of samples) {
    const sorted = motionIdx.map((i) => s.scores[i] ?? 0).sort((a, b) => b - a)
    s.scores.push(sorted[k - 1] ?? null)
    s.active.push(motionIdx.filter((i) => s.active[i]).length >= k)
  }
}

function fused(algorithms: Algorithm[]) {
  const s = algorithms
    .filter((a) => a.calibrated && a.score !== null)
    .map((a) => a.score!)
  return s.length ? Math.max(...s) : null
}

const within = (a: number, b: number) =>
  samples.filter((s) => s.t >= a && s.t < b)
const quietSamples = quiet.flatMap((q) => within(q.start, q.end))
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.floor(s.length / 2)] : NaN
}
function auc(pos: number[], neg: number[]) {
  if (!pos.length || !neg.length) return NaN
  let wins = 0
  for (const p of pos)
    for (const n of neg) wins += p > n ? 1 : p === n ? 0.5 : 0
  return wins / (pos.length * neg.length)
}
const pct = (x: number) =>
  Number.isFinite(x) ? `${Math.round(100 * x)}%` : "—"
const num = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : "—")

console.log(
  `Nagranie: ${file}${decimate > 1 ? ` (co ${decimate}. ramka: ${50 / decimate} ramek/s na łącze)` : ""}`
)
console.log(
  `Łącza z ramkami: ${links
    .filter((l) => l.frames)
    .map((l) => `${l.link.name} (${l.frames})`)
    .join(", ")}; ` +
    `punktów: ${learns.length}; cisza: ${quiet.map((q) => `${((q.end - q.start) / 1000).toFixed(0)} s`).join(" + ")}\n`
)

for (const kind of ["motion", "presence"] as const) {
  const idx = infos.flatMap((info, i) => (info.kind === kind ? [i] : []))
  if (kind === "motion") {
    console.log(
      "| Ruch | Wykryte dojścia | Opóźnienie (mediana) | Cisza: czas ponad progiem | Cisza: alarm | Cisza: max wyniku | AUC dojście vs cisza |"
    )
    console.log("|---|---|---|---|---|---|---|")
  } else {
    console.log(
      "\n| Obecność | Wykryte stania | Cisza: czas ponad progiem | Cisza: stan „obecny” | Cisza: max wyniku | AUC stanie vs cisza |"
    )
    console.log("|---|---|---|---|---|---|")
  }
  for (const i of idx) {
    const score = (s: Sample) => s.scores[i] ?? 0
    const q = quietSamples.map(score)
    const quietOver = q.filter((v) => v > 1).length / q.length
    const quietActive =
      quietSamples.filter((s) => s.active[i]).length / quietSamples.length
    if (kind === "motion") {
      const gos = learns.map((l) => within(l.t, l.t + GO_MS))
      const latencies = gos.flatMap((w, j) => {
        const first = w.find((s) => score(s) > 1)
        return first ? [first.t - learns[j].t] : []
      })
      const goScores = gos.flat().map(score)
      console.log(
        `| ${infos[i].name} | ${latencies.length}/${gos.length} | ${latencies.length ? `${(median(latencies) / 1000).toFixed(1)} s` : "—"} | ` +
          `${pct(quietOver)} | ${pct(quietActive)} | ${num(Math.max(...q))} | ${num(auc(goScores, q))} |`
      )
    } else {
      // ostatnie 2 s stania: okna detektorów obecności są wtedy w większości z bezruchu
      const tails = learns.map((l) =>
        within(l.t + GO_MS + HOLD_MS - 2000, l.t + GO_MS + HOLD_MS)
      )
      const detected = tails.filter((w) => median(w.map(score)) > 1).length
      console.log(
        `| ${infos[i].name} | ${detected}/${tails.length} | ${pct(quietOver)} | ${pct(quietActive)} | ` +
          `${num(Math.max(...q))} | ${num(auc(tails.flat().map(score), q))} |`
      )
    }
  }
}

if (showPoints) {
  console.log(
    "\nWynik w punktach: ruch = maksimum w czasie dojścia, obecność = mediana ostatnich 2 s stania"
  )
  console.log(`| Punkt (x, y) | ${infos.map((i) => i.name).join(" | ")} |`)
  console.log(`|---|${infos.map(() => "---").join("|")}|`)
  for (const l of learns) {
    const go = within(l.t, l.t + GO_MS)
    const tail = within(l.t + GO_MS + HOLD_MS - 2000, l.t + GO_MS + HOLD_MS)
    const cells = infos.map((info, i) =>
      info.kind === "motion"
        ? num(Math.max(...go.map((s) => s.scores[i] ?? 0)))
        : num(median(tail.map((s) => s.scores[i] ?? 0)))
    )
    console.log(
      `| (${l.x!.toFixed(2)}, ${l.y!.toFixed(2)}) | ${cells.join(" | ")} |`
    )
  }
}
