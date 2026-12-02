// Sesja syntetyczna bez płytek: odgrywa surowy zrzut CSI przez prawdziwy silnik (engine.ts, bez portu) z nagrywaniem
// sesji, kalibracją i etykietami dopisanymi według harmonogramu. Sprawdza nagrywanie (session.ts) i analizę:
// `pnpm analyze <katalog>` na wyniku musi dać różnicę żywo/odtwarzanie (clock: host) = 0.
//
//   pnpm synth <zrzut.log> [EXP]
//
// Czas hosta wyprowadzamy z zegara ESP (local_timestamp) zrzutu. Etykiety prób nie odpowiadają temu, co działo się
// w nagraniu: to test toru danych, nie wynik eksperymentu.

import { readFileSync } from "node:fs"
import path from "node:path"

const file = process.argv[2]
const exp = process.argv[3] ?? "SYNTH"
if (!file) {
  console.error("użycie: pnpm synth <zrzut.log> [EXP]")
  process.exit(1)
}

process.env.CSI_SESSION_DIR ??= path.resolve(
  process.cwd(),
  "..",
  "data",
  "sessions"
)
const { CsiEngine } = await import("../lib/csi/engine")
const { CALIBRATION_DELAY_MS, CALIBRATION_MS } =
  await import("../lib/csi/timing")

// Linie zrzutu z czasem hosta z zegara ESP (sklejonym po przekręceniu i restartach).
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0)
let offset = 0
let prev: number | null = null
let first: number | null = null
const lines: { t: number; text: string }[] = []
for (const raw of readFileSync(file, "utf8").split("\n")) {
  const text = raw.trim()
  if (!text || text.startsWith("#")) continue
  const m =
    /^(?:CSI_DATA,[^,]*,[^,]*(?:,[^,]*){15},|CSIX(?:,[^,]*){8},)(\d+),/.exec(
      text
    )
  if (!m) continue
  const esp = Number(m[1])
  if (prev !== null && esp < prev)
    offset += prev > 2 ** 32 - 10_000_000 && esp < 10_000_000 ? 2 ** 32 : prev
  prev = esp
  first ??= esp + offset
  lines.push({ t: T0 + Math.round((esp + offset - first) / 1000), text })
}
if (!lines.length) throw new Error("brak linii CSI w zrzucie")
const end = lines[lines.length - 1].t

let clock = T0
const engine = new CsiEngine({ connect: false, clock: () => clock })

// Harmonogram: sesja, kalibracja w sesji, potem próby po 40 s (pusto 20 s, wejście, stanie, wyjście).
type Action = { t: number; run: () => unknown }
const actions: Action[] = []
const at = (t: number, run: Action["run"]) => actions.push({ t, run })
const label = (type: string, data: Record<string, unknown> = {}) =>
  engine.label(type, { source: "schedule", ...data })

at(T0 + 1000, () =>
  engine.startSession({
    exp,
    label: "synth",
    meta: { place: "zrzut", synthetic: true, source_file: path.basename(file) },
  })
)
at(T0 + 2000, () => {
  label("calibration_empty_start")
  const err = engine.calibrate()
  if (err) throw new Error(err)
})
const calEnd = T0 + 2000 + CALIBRATION_DELAY_MS + CALIBRATION_MS
at(calEnd, () => label("calibration_empty_stop"))
const plan = [
  ["P0", "stand"],
  ["P1", "stand"],
  ["P4", "stand"],
  ["P5", "stand"],
  ["P1", "pass"],
] as const
let n = 0
for (let t = calEnd + 2000; t + 40_000 < end - 2000; t += 40_000) {
  const [position, trialType] = plan[n % plan.length]
  const d = { position, trial: ++n, trial_type: trialType }
  at(t, () => label("trial_start", d))
  if (position !== "P0") {
    at(t + 20_000, () => label("enter", d))
    if (trialType === "stand") at(t + 22_000, () => label("hold_start", d))
    at(t + (trialType === "stand" ? 35_000 : 24_000), () => label("exit", d))
  }
  at(t + 40_000 - 100, () => label("trial_end", d))
  if (n === 4) {
    at(t + 1000, () =>
      label("interference_start", { interference: "esp32-10pps" })
    )
    at(t + 39_000, () =>
      label("interference_stop", { interference: "esp32-10pps" })
    )
  }
}
actions.sort((a, b) => a.t - b.t)

let nextTick = T0
let ai = 0
async function advance(t: number) {
  while (nextTick <= t || (ai < actions.length && actions[ai].t <= t)) {
    if (ai < actions.length && actions[ai].t < nextTick) {
      clock = actions[ai].t
      await actions[ai++].run()
    } else {
      clock = nextTick
      engine.flush(nextTick)
      nextTick += 100
    }
  }
}
for (const l of lines) {
  await advance(l.t)
  clock = l.t
  engine.onLine(l.text, l.t)
}
await advance(end + 1000)
clock = end + 1000
const done = await engine.stopSession()
console.log(`sesja: ${done?.dir} (${n} prób, ${lines.length} linii CSI)`)
process.exit(0)
