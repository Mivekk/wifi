// Analiza sesji pomiarowych (RnD-plan3 sekcja 7, ZMIANY-W-KODZIE 3.5).
//
//   pnpm analyze <katalog sesji> [<katalog sesji> ...] [--out <katalog>] [--source live|host|esp]
//                [--exclude-trial N[,N...]] [--until-min M]
//
// Wynik: analysis/<EXP>/trials.csv, summary.md i timeline-<sesja>.svg (EXP z meta.json pierwszej sesji).
// --source: z której serii liczyć metryki: zapisanej na żywo (stats.csv, domyślnie) albo odtworzonej (replay.ts).
// --exclude-trial: numery prób do pominięcia (np. zakłócona próba); cały ich odcinek [trial_start, trial_end]
//   wypada też z liczenia pustej strefy. Wykluczenia są wypisane w summary.md.
// --until-min: analiza tylko M minut od końca pierwszej kalibracji w sesji (np. zakłócona końcówka EXP-03).
//
// Definicje:
// - detected_enter: decyzja INTRUSION w którejkolwiek chwili [enter, exit] (dla prób `pass` to wynik próby);
// - detected_hold (tylko `stand`): INTRUSION w którejkolwiek chwili [hold_start + 5 s, exit];
// - latency: pierwszy tick INTRUSION w [enter, exit] minus enter (przy source=key: z potwierdzenia klawiszem);
// - fałszywy alarm: przejście CLEAR → INTRUSION przy armed = 1 w czasie pustej strefy, czyli poza
//   [enter − 5 s, exit + 5 s] każdej próby, poza kalibracją i poza odcinkami „obca osoba” (te osobno);
// - d' i AUC wyniku obecności: zajęta = [hold_start + 5 s, exit] prób `stand`, pusta = czas pustej strefy.

import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"

import { IntrusionDecision } from "../lib/csi/decision"
import { median } from "../lib/csi/math"
import {
  loadSession,
  runPipeline,
  type SeriesRow,
  type Session,
  type SessionEvent,
} from "../lib/csi/replay"
import { auc, dPrime, formatRatio, mean, ruleOfThree } from "../lib/csi/stats"

/**
 * Margines wokół wejścia i wyjścia. Alarm gaśnie ~8 s po wyjściu (ruch ~4 s ciszy + decyzja 3 s; EXP-01 2026-12-02),
 * więc przy 5 s ogon próby wpadał do pustej strefy jako „czas z alarmem”.
 */
const MARGIN_MS = 10_000
const HOLD_SKIP_MS = 5000
const CONFIRM_SWEEP = [1, 2, 3, 5]

const args = process.argv.slice(2)
const opt = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const dirs = args.filter(
  (a, i) =>
    !a.startsWith("--") &&
    !["--out", "--source", "--exclude-trial", "--until-min"].includes(
      args[i - 1]
    )
)
if (!dirs.length) {
  console.error(
    "użycie: pnpm analyze <katalog sesji> [...] [--out katalog] [--source live|host|esp]"
  )
  process.exit(1)
}
const source = (opt("--source") ?? "live") as "live" | "host" | "esp"
const untilMin = opt("--until-min") ? Number(opt("--until-min")) : null
const excludedTrials = new Set(
  (opt("--exclude-trial") ?? "").split(",").filter(Boolean).map(Number)
)

type Trial = {
  session: string
  trial: number | null
  trialType: string
  position: string
  startMs: number
  enterMs: number | null
  holdMs: number | null
  exitMs: number | null
  endMs: number | null
  interference: string | null
}

type Window = { from: number; to: number; kind: string }

type Analysed = {
  session: Session
  series: SeriesRow[]
  trials: Trial[]
  interference: Window[]
  foreign: Window[]
  /** odcinki prób z --exclude-trial */
  excluded: Window[]
  /** wyłączone z pustej strefy: obca osoba, pominięte próby, czas przed kalibracją w sesji */
  blocked: Window[]
  emptyMask: boolean[]
  replay: { host: Mismatch; esp: Mismatch }
}

type Mismatch = { compared: number; differ: number; firstDiffMs: number | null }

// ---------- Zdarzenia → próby i okna ----------

function trialsOf(session: Session): Trial[] {
  const trials: Trial[] = []
  let cur: Trial | null = null
  let interference: string | null = null
  // czasy z klawisza (source=key) mają pierwszeństwo przed harmonogramem
  const setTime = (
    t: Trial,
    key: "enterMs" | "holdMs" | "exitMs",
    e: SessionEvent
  ) => {
    const fromKey = e.data.source !== "schedule"
    const flag = `${key}Key` as const
    const tt = t as Trial & Record<string, unknown>
    if (t[key] === null || (fromKey && !tt[flag])) {
      t[key] = e.hostMs
      tt[flag] = fromKey
    }
  }
  const open = (e: SessionEvent): Trial => ({
    session: session.id,
    trial: (e.data.trial as number) ?? null,
    trialType: (e.data.trial_type as string) ?? "stand",
    position: (e.data.position as string) ?? "?",
    startMs: e.hostMs,
    enterMs: null,
    holdMs: null,
    exitMs: null,
    endMs: null,
    interference,
  })
  for (const e of session.events) {
    if (e.type === "interference_start")
      interference = (e.data.interference as string) ?? "?"
    if (e.type === "interference_stop") interference = null
    if (e.type === "trial_start") {
      if (cur) trials.push(cur)
      cur = open(e)
    } else if (["enter", "hold_start", "exit"].includes(e.type)) {
      cur ??= open(e)
      setTime(
        cur,
        e.type === "enter"
          ? "enterMs"
          : e.type === "exit"
            ? "exitMs"
            : "holdMs",
        e
      )
      if (e.type === "enter" && interference) cur.interference = interference
    } else if (e.type === "trial_end" && cur) {
      cur.endMs = e.hostMs
      trials.push(cur)
      cur = null
    }
  }
  if (cur) trials.push(cur)
  return trials
}

function windows(
  session: Session,
  start: string,
  stop: string,
  kindKey?: string
): Window[] {
  const out: Window[] = []
  let open: { from: number; kind: string } | null = null
  const endMs = session.lines.at(-1)?.hostMs ?? Infinity
  for (const e of session.events) {
    if (e.type === start && !open)
      open = {
        from: e.hostMs,
        kind: kindKey ? String(e.data[kindKey] ?? "?") : start,
      }
    if (e.type === stop && open) {
      out.push({ ...open, to: e.hostMs })
      open = null
    }
  }
  if (open) out.push({ ...open, to: endMs })
  return out
}

const inside = (t: number, w: { from: number; to: number }) =>
  t >= w.from && t <= w.to

// ---------- Seria i maska pustej strefy ----------

function emptyMaskOf(series: SeriesRow[], trials: Trial[], foreign: Window[]) {
  const busy = trials
    .filter((t) => t.enterMs !== null)
    .map((t) => ({
      from: t.enterMs! - MARGIN_MS,
      to: (t.exitMs ?? t.endMs ?? t.enterMs! + 60_000) + MARGIN_MS,
    }))
  return series.map(
    (r) =>
      r.decision !== "BLIND" &&
      r.armed &&
      !busy.some((w) => inside(r.hostMs, w)) &&
      !foreign.some((w) => inside(r.hostMs, w))
  )
}

/** Przejścia CLEAR → INTRUSION w tickach spełniających warunek. */
function onsets(series: SeriesRow[], where: (i: number) => boolean) {
  let n = 0
  for (let i = 1; i < series.length; i++)
    if (
      series[i].decision === "INTRUSION" &&
      series[i - 1].decision === "CLEAR" &&
      where(i)
    )
      n++
  return n
}

function durationH(series: SeriesRow[], mask: (i: number) => boolean) {
  let ms = 0
  for (let i = 1; i < series.length; i++)
    if (mask(i)) ms += Math.min(series[i].hostMs - series[i - 1].hostMs, 1000)
  return ms / 3_600_000
}

function compare(
  live: SeriesRow[],
  other: SeriesRow[],
  fromMs: number
): Mismatch {
  const byTime = new Map(other.map((r) => [r.hostMs, r]))
  let compared = 0
  let differ = 0
  let firstDiffMs: number | null = null
  for (const r of live) {
    if (r.hostMs < fromMs) continue
    const o = byTime.get(r.hostMs)
    if (!o) continue
    compared++
    if (o.decision !== r.decision) {
      differ++
      firstDiffMs ??= r.hostMs
    }
  }
  return { compared, differ, firstDiffMs }
}

/** Decyzja od nowa na zapisanej serii, z innym confirmS (przemiatanie). */
function redecide(series: SeriesRow[], confirmS: number): SeriesRow[] {
  const d = new IntrusionDecision({ confirmS })
  return series.map((r) => {
    const out = d.update(r.hostMs, {
      calibrated: r.decision !== "BLIND",
      calibrating: false,
      armed: r.armed,
      motionAlarm: r.motionAlarm,
      presenceScore: r.presenceScore,
    })
    return { ...r, decision: out.decision, reason: out.reason }
  })
}

// ---------- Metryki prób ----------

type TrialResult = Trial & {
  detectedEnter: boolean | null
  detectedHold: boolean | null
  firstIntrusionMs: number | null
  firstReason: string | null
  latencyS: number | null
  maxPresence: number | null
  maxMotion: number | null
  falseAlarms: number
  alarmS: number
  /** alarm trwał już tuż przed wejściem: próba nie mówi nic o wykryciu (np. alarm zablokowany od dawna) */
  alarmBeforeEnter: boolean | null
}

function evaluateTrial(t: Trial, series: SeriesRow[]): TrialResult {
  const exit = t.exitMs ?? t.endMs ?? Infinity
  const inRange = (from: number, to: number) =>
    series.filter((r) => r.hostMs >= from && r.hostMs <= to)
  const res: TrialResult = {
    ...t,
    detectedEnter: null,
    detectedHold: null,
    firstIntrusionMs: null,
    firstReason: null,
    latencyS: null,
    maxPresence: null,
    maxMotion: null,
    falseAlarms: 0,
    alarmS: 0,
    alarmBeforeEnter: null,
  }
  // pusty odcinek próby: od startu do wejścia − margines (albo cała próba w P0)
  const quietTo = t.enterMs !== null ? t.enterMs - MARGIN_MS : (t.endMs ?? exit)
  const quiet = new Set(inRange(t.startMs, quietTo))
  res.falseAlarms = onsets(
    series,
    (i) => quiet.has(series[i]) && series[i].armed
  )
  if (t.enterMs === null) return res
  const before = series.filter((r) => r.hostMs < t.enterMs!).at(-1)
  res.alarmBeforeEnter = before ? before.decision === "INTRUSION" : null
  const occ = inRange(t.enterMs, exit)
  const first = occ.find((r) => r.decision === "INTRUSION")
  res.detectedEnter = !!first
  res.firstIntrusionMs = first?.hostMs ?? null
  res.firstReason = first?.reason ?? null
  res.latencyS = first ? (first.hostMs - t.enterMs) / 1000 : null
  res.maxPresence = maxOf(occ.map((r) => r.presenceScore))
  res.maxMotion = maxOf(occ.map((r) => r.motionScore))
  res.alarmS = occ.filter((r) => r.decision === "INTRUSION").length * 0.1
  if (t.trialType === "stand" && t.holdMs !== null)
    res.detectedHold = inRange(t.holdMs + HOLD_SKIP_MS, exit).some(
      (r) => r.decision === "INTRUSION"
    )
  return res
}

function maxOf(xs: (number | null)[]) {
  const v = xs.filter((x): x is number => x !== null)
  return v.length ? Math.max(...v) : null
}

// ---------- Główny przebieg ----------

const analysed: Analysed[] = dirs.map((dir) => {
  const session = loadSession(path.resolve(dir))
  const host = runPipeline(session, { clock: "host", calibration: "live" })
  const esp = runPipeline(session, { clock: "esp", calibration: "live" })
  // porównujemy od pierwszego końca kalibracji w sesji: wcześniej silnik na żywo miał historię sprzed sesji
  const calDone =
    session.events.find((e) => e.type === "calibration_done")?.hostMs ??
    Infinity
  const full =
    source === "live" ? session.stats : source === "host" ? host : esp
  const cutMs =
    untilMin !== null && calDone < Infinity
      ? calDone + untilMin * 60_000
      : Infinity
  const series = full.filter((r) => r.hostMs <= cutMs)
  if (cutMs < Infinity)
    session.events = session.events.filter((e) => e.hostMs <= cutMs)
  const all = trialsOf(session)
  const trials = all.filter((t) => !excludedTrials.has(t.trial ?? -1))
  const excluded: Window[] = all
    .filter((t) => excludedTrials.has(t.trial ?? -1))
    .map((t) => ({
      from: t.startMs,
      to: t.endMs ?? (t.exitMs ?? t.enterMs ?? t.startMs) + MARGIN_MS,
      kind: `próba ${t.trial}`,
    }))
  const foreign = windows(
    session,
    "foreign_person_start",
    "foreign_person_stop"
  )
  // Przed pierwszą kalibracją w sesji silnik działa na kalibracji sprzed sesji (EXP-01 02:43: zablokowany alarm
  // z poprzedniej kalibracji liczył się jako fałszywy), więc ten odcinek nie jest pustą strefą.
  const blocked: Window[] = [
    ...foreign,
    ...excluded,
    ...(calDone < Infinity
      ? [{ from: -Infinity, to: calDone, kind: "przed kalibracją w sesji" }]
      : []),
  ]
  return {
    session,
    series,
    trials,
    excluded,
    interference: windows(
      session,
      "interference_start",
      "interference_stop",
      "interference"
    ),
    foreign,
    blocked,
    emptyMask: emptyMaskOf(series, trials, blocked),
    replay: {
      host: compare(session.stats, host, calDone),
      esp: compare(session.stats, esp, calDone),
    },
  }
})

const exp = String(analysed[0].session.meta.exp ?? "EXP")
const outDir = path.resolve(
  opt("--out") ?? path.join(process.cwd(), "..", "analysis", exp)
)
mkdirSync(outDir, { recursive: true })

const results = analysed.flatMap((a) =>
  a.trials.map((t) => evaluateTrial(t, a.series))
)

// trials.csv
const header = [
  "session",
  "trial",
  "trial_type",
  "position",
  "interference",
  "enter_ms",
  "hold_start_ms",
  "exit_ms",
  "detected_enter",
  "detected_hold",
  "first_intrusion_ms",
  "first_reason",
  "latency_s",
  "max_presence_score",
  "max_motion_score",
  "mean_p_present_hold",
  "min_p_present_hold",
  "max_p_moving_enter",
  "false_alarm_count",
  "alarm_before_enter",
  "alarm_s",
]
const cell = (v: unknown) =>
  v === null || v === undefined
    ? ""
    : typeof v === "boolean"
      ? v
        ? "1"
        : "0"
      : typeof v === "number" && !Number.isInteger(v)
        ? v.toFixed(3)
        : String(v)
writeFileSync(
  path.join(outDir, "trials.csv"),
  [
    header.join(","),
    ...results.map((r) =>
      [
        r.session,
        r.trial,
        r.trialType,
        r.position,
        r.interference,
        r.enterMs,
        r.holdMs,
        r.exitMs,
        r.detectedEnter,
        r.detectedHold,
        r.firstIntrusionMs,
        r.firstReason,
        r.latencyS,
        r.maxPresence,
        r.maxMotion,
        null, // p_present i p_moving: Z7 (procenty z kalibracji) jeszcze nie wdrożone
        null,
        null,
        r.falseAlarms,
        r.alarmBeforeEnter,
        r.alarmS,
      ]
        .map(cell)
        .join(",")
    ),
  ].join("\n") + "\n"
)

// summary.md
const md: string[] = []
const p = (s = "") => md.push(s)
const f = (x: number | null | undefined, d = 2) =>
  x === null || x === undefined || Number.isNaN(x) ? "—" : x.toFixed(d)

p(`# ${exp}: podsumowanie`)
p()
p(
  `Sesje: ${analysed.map((a) => `\`${a.session.id}\``).join(", ")}. Seria: ${source === "live" ? "zapisana na żywo (stats.csv)" : `odtworzona (clock: ${source})`}.`
)
p(
  `Commit: ${[...new Set(analysed.map((a) => (a.session.meta.git as { commit?: string } | undefined)?.commit?.slice(0, 7) ?? "?"))].join(", ")}` +
    `${analysed.some((a) => (a.session.meta.git as { dirty?: boolean } | undefined)?.dirty) ? " (z niezatwierdzonymi zmianami)" : ""}` +
    ` · packet rate ${[...new Set(analysed.map((a) => a.session.meta.csi_rate))].join(", ")} · margines ${MARGIN_MS / 1000} s.`
)
const synthetic = analysed.some(
  (a) => (a.session.meta.user as { synthetic?: boolean } | undefined)?.synthetic
)
if (synthetic)
  p(
    "\n> **Sesja syntetyczna** (scripts/synth-session.ts): etykiety z harmonogramu nie odpowiadają temu, co działo się w nagraniu. Liczby sprawdzają tylko tor danych, to nie jest wynik eksperymentu."
  )
for (const a of analysed)
  if (
    a.session.meta.calibrated_at_start &&
    !a.session.events.some((e) => e.type === "calibration")
  )
    p(
      `\n> Sesja \`${a.session.id}\` nie ma kalibracji w nagraniu: odtworzenie nie odtworzy wyniku na żywo.`
    )

if (untilMin !== null)
  p(
    `\n> Analiza przycięta do ${untilMin} min od końca pierwszej kalibracji w sesji (\`--until-min\`).`
  )
for (const a of analysed)
  if (a.excluded.length)
    p(
      `\n> Pominięte (\`--exclude-trial\`) w \`${a.session.id}\`: ${a.excluded.map((w) => w.kind).join(", ")}; ich odcinki nie liczą się też jako pusta strefa.`
    )

// Czułość
p("\n## Czułość na pozycję\n")
p(
  "| Pozycja | typ | wykryte wejście | alarm trwa przy staniu (od +5 s) | opóźnienie mediana / maks. (s) | nieoceniane: alarm trwał przed wejściem |"
)
p("|---|---|---|---|---|---|")
const groups = new Map<string, TrialResult[]>()
for (const r of results.filter((r) => r.enterMs !== null)) {
  const key = `${r.position}|${r.trialType}`
  groups.set(key, [...(groups.get(key) ?? []), r])
}
for (const [key, all] of [...groups].sort()) {
  const [pos, type] = key.split("|")
  // próba z alarmem już przed wejściem nie sprawdza wykrycia
  const rs = all.filter((r) => !r.alarmBeforeEnter)
  const enter = rs.filter((r) => r.detectedEnter).length
  const holdRs = rs.filter((r) => r.detectedHold !== null)
  const hold = holdRs.filter((r) => r.detectedHold).length
  const lat = rs.flatMap((r) => (r.latencyS === null ? [] : [r.latencyS]))
  p(
    `| ${pos} | ${type} | ${formatRatio(enter, rs.length)} | ${type === "stand" ? formatRatio(hold, holdRs.length) : "—"} | ${lat.length ? `${f(median(lat), 1)} / ${f(Math.max(...lat), 1)}` : "—"} | ${all.length - rs.length}/${all.length} |`
  )
}
const passes = results.filter(
  (r) => r.trialType === "pass" && r.enterMs !== null && !r.alarmBeforeEnter
)
if (passes.length)
  p(
    `\nPróby \`pass\` (przejście bez zatrzymania) z alarmem: ${formatRatio(passes.filter((r) => r.detectedEnter).length, passes.length)}.`
  )
p(
  "\nPrzedziały: 95% Wilsona. Opóźnienie liczone od etykiety wejścia; przy `source=key` zawiera czas reakcji osoby przy laptopie."
)

// Fałszywe alarmy
p("\n## Fałszywe alarmy (pusta strefa)\n")
p(
  "| Warunek | czas pustej strefy | alarmy (włączenia) | na godzinę | górna granica 95% przy 0 | czas z alarmem |"
)
p("|---|---|---|---|---|---|")
const conditions = new Set<string>(["brak"])
const stuckAlarm: string[] = []
for (const a of analysed) for (const w of a.interference) conditions.add(w.kind)
for (const cond of conditions) {
  let hours = 0
  let count = 0
  let alarmH = 0
  for (const a of analysed) {
    const inCond = (i: number) => {
      const w = a.interference.find((w) => inside(a.series[i].hostMs, w))
      return cond === "brak" ? !w : w?.kind === cond
    }
    const mask = (i: number) => a.emptyMask[i] && inCond(i)
    hours += durationH(a.series, mask)
    count += onsets(a.series, mask)
    alarmH += durationH(
      a.series,
      (i) => mask(i) && a.series[i].decision === "INTRUSION"
    )
  }
  const alarmPct = hours > 0 ? (100 * alarmH) / hours : NaN
  if (alarmPct > 20) stuckAlarm.push(`${cond}: ${f(alarmPct, 0)}%`)
  p(
    `| zakłócenie: ${cond} | ${f(hours * 60, 1)} min | ${count} | ${f(hours > 0 ? count / hours : NaN, 1)} | ${count === 0 ? f(ruleOfThree(hours), 1) : "—"} | ${f(alarmPct, 0)}% |`
  )
}
{
  let hours = 0
  let count = 0
  for (const a of analysed) {
    const mask = (i: number) =>
      a.series[i].decision !== "BLIND" &&
      a.series[i].armed &&
      a.foreign.some((w) => inside(a.series[i].hostMs, w))
    hours += durationH(a.series, mask)
    count += onsets(a.series, mask)
  }
  if (hours > 0)
    p(
      `| obca osoba w pobliżu (osobno) | ${f(hours * 60, 1)} min | ${count} | ${f(count / hours, 1)} | — |`
    )
}

p(
  "\nAlarmy liczymy jako włączenia (CLEAR → INTRUSION). Alarm, który się nie wyłącza, daje mało włączeń, dlatego podajemy też czas z alarmem."
)
if (stuckAlarm.length)
  p(
    `\n> **Uwaga: alarm trwał przez dużą część pustej strefy (${stuckAlarm.join(", ")}).** Wyniki czułości są wtedy niewiarygodne: próby z alarmem już przed wejściem nie są liczone (kolumna „nieoceniane”).`
  )

// Separowalność
p("\n## Separowalność wyniku obecności (niezależnie od progu)\n")
const emptyScores = analysed.flatMap((a) =>
  a.series.flatMap((r, i) =>
    a.emptyMask[i] && r.presenceScore !== null ? [r.presenceScore] : []
  )
)
p(
  `Pusta strefa: ${emptyScores.length} ticków, średnia ${f(mean(emptyScores))}.`
)
p()
p("| Pozycja | ticki zajęte | średnia | d' | AUC |")
p("|---|---|---|---|---|")
const positions = [...new Set(results.map((r) => r.position))].sort()
for (const pos of positions) {
  const occ = analysed.flatMap((a) =>
    a.trials
      .filter(
        (t) =>
          t.position === pos && t.trialType === "stand" && t.holdMs !== null
      )
      .flatMap((t) =>
        a.series.flatMap((r) =>
          r.hostMs >= t.holdMs! + HOLD_SKIP_MS &&
          r.hostMs <= (t.exitMs ?? t.endMs ?? Infinity) &&
          r.presenceScore !== null
            ? [r.presenceScore]
            : []
        )
      )
  )
  if (!occ.length) continue
  p(
    `| ${pos} | ${occ.length} | ${f(mean(occ))} | ${f(dPrime(occ, emptyScores))} | ${f(auc(occ, emptyScores))} |`
  )
}

// Przemiatanie confirmS
p(
  "\n## Przemiatanie czasu potwierdzenia (`confirmS`, offline na zapisanej serii)\n"
)
p(
  "| confirmS | wejście (wszystkie) | stanie (`stand`) | `pass` z alarmem | fałszywe alarmy / h | opóźnienie mediana (s) |"
)
p("|---|---|---|---|---|---|")
for (const c of CONFIRM_SWEEP) {
  const rs = analysed.flatMap((a) => {
    const s = redecide(a.series, c)
    return a.trials.map((t) => evaluateTrial(t, s))
  })
  let hours = 0
  let fa = 0
  for (const a of analysed) {
    const s = redecide(a.series, c)
    const mask = emptyMaskOf(s, a.trials, a.blocked)
    const noInterf = (i: number) =>
      mask[i] && !a.interference.some((w) => inside(s[i].hostMs, w))
    hours += durationH(s, noInterf)
    fa += onsets(s, noInterf)
  }
  const ent = rs.filter((r) => r.enterMs !== null && !r.alarmBeforeEnter)
  const hold = ent.filter((r) => r.detectedHold !== null)
  const pass = ent.filter((r) => r.trialType === "pass")
  const lat = ent.flatMap((r) => (r.latencyS === null ? [] : [r.latencyS]))
  p(
    `| ${c} s | ${formatRatio(ent.filter((r) => r.detectedEnter).length, ent.length)} | ${formatRatio(hold.filter((r) => r.detectedHold).length, hold.length)} | ${formatRatio(pass.filter((r) => r.detectedEnter).length, pass.length)} | ${f(hours > 0 ? fa / hours : NaN, 1)} | ${lat.length ? f(median(lat), 1) : "—"} |`
  )
}

// Dawka zakłócenia i jakość toru danych
p("\n## Dawka zakłócenia i jakość toru danych\n")
p(
  "| Warunek | czas | obce ramki (firmware) / s | efektywny packet rate | straty / s | maks. przerwa (ms) |"
)
p("|---|---|---|---|---|---|")
for (const cond of conditions) {
  let ms = 0
  let foreign = 0
  const rates: number[] = []
  let lost = 0
  let maxGap = 0
  for (const a of analysed) {
    const s = a.series
    for (let i = 1; i < s.length; i++) {
      if (s[i].decision === "BLIND" && cond === "brak") continue
      const w = a.interference.find((w) => inside(s[i].hostMs, w))
      if (cond === "brak" ? w : w?.kind !== cond) continue
      const dt = Math.min(s[i].hostMs - s[i - 1].hostMs, 1000)
      ms += dt
      foreign += Math.max(0, s[i].foreignDropped - s[i - 1].foreignDropped)
      rates.push(s[i].rate)
      // `lost` to suma z okna 1 s, więc na tick (100 ms) bierzemy jej część
      lost += (s[i].lost * dt) / 1000
      maxGap = Math.max(maxGap, s[i].maxGapMs)
    }
  }
  if (!ms) continue
  p(
    `| ${cond === "brak" ? "bez zakłócenia" : cond} | ${f(ms / 60_000, 1)} min | ${f((1000 * foreign) / ms, 1)} | ${f(mean(rates), 1)} | ${f((1000 * lost) / ms, 2)} | ${f(maxGap, 0)} |`
  )
}
p(
  "\nObce ramki: przyrost licznika `CSI_FOREIGN_DROPPED` z firmware odbiornika. Brak linii licznika = zero obcych ramek (firmware drukuje go tylko przy przyroście)."
)

// Dryf (EXP-03)
p("\n## Dryf pustej strefy (pierwsza vs druga połowa czasu pustej strefy)\n")
p(
  "| Sesja | wynik obecności 1. / 2. połowa | RSSI 1. / 2. połowa (dBm) | alarmy 1. / 2. połowa |"
)
p("|---|---|---|---|")
for (const a of analysed) {
  const idx = a.series.flatMap((_, i) => (a.emptyMask[i] ? [i] : []))
  if (idx.length < 20) continue
  const half = [idx.slice(0, idx.length >> 1), idx.slice(idx.length >> 1)]
  const vals = (ix: number[], k: "presenceScore" | "rssi") =>
    ix.flatMap((i) => (a.series[i][k] === null ? [] : [a.series[i][k]!]))
  const alarms = half.map((h) => {
    const set = new Set(h)
    return onsets(a.series, (i) => set.has(i))
  })
  p(
    `| ${a.session.id} | ${f(mean(vals(half[0], "presenceScore")))} / ${f(mean(vals(half[1], "presenceScore")))} | ${f(mean(vals(half[0], "rssi")), 1)} / ${f(mean(vals(half[1], "rssi")), 1)} | ${alarms[0]} / ${alarms[1]} |`
  )
}

// Żywo vs odtwarzanie
p(
  "\n## Różnica żywo / odtwarzanie (decyzja, od końca pierwszej kalibracji w sesji)\n"
)
p("| Sesja | ticki | różne (clock: host) | różne (clock: esp) |")
p("|---|---|---|---|")
for (const a of analysed) {
  const { host, esp } = a.replay
  const pct = (m: Mismatch) =>
    m.compared ? `${m.differ} (${f((100 * m.differ) / m.compared, 2)}%)` : "—"
  p(`| ${a.session.id} | ${host.compared} | ${pct(host)} | ${pct(esp)} |`)
}
p(
  "\n`clock: host` musi dać 0: to ten sam potok na tych samych ramkach i czasach, więc sprawdza samo nagrywanie. `clock: esp` pokazuje, ile zmienia zegar odbiornika zamiast zegara hosta."
)

p("\n## Procenty z kalibracji (`p_present`, `p_moving`)\n")
p(
  "Brak: etap kalibracji „z osobą” (Z7) nie jest wdrożony, więc nie liczymy Briera, log-straty ani AUC dla procentów."
)

// Wykresy przebiegu
p("\n## Przebieg\n")
for (const a of analysed) {
  const name = `timeline-${a.session.id}.svg`
  writeFileSync(path.join(outDir, name), timelineSvg(a))
  p(`![${a.session.id}](${name})`)
}

writeFileSync(path.join(outDir, "summary.md"), md.join("\n") + "\n")
console.log(md.join("\n"))
console.error(`\nzapisano: ${path.relative(process.cwd(), outDir)}/`)

// ---------- Wykres SVG (bez bibliotek) ----------

function timelineSvg(a: Analysed) {
  const s = a.series
  const W = 1200
  const H = 320
  const L = 40
  const R = 10
  const T = 30
  const B = 30
  const t0 = s[0]?.hostMs ?? 0
  const t1 = s.at(-1)?.hostMs ?? t0 + 1
  const YMAX = 3
  const x = (t: number) => L + ((t - t0) / Math.max(1, t1 - t0)) * (W - L - R)
  const y = (v: number) => T + (1 - Math.min(v, YMAX) / YMAX) * (H - T - B)
  const step = Math.max(1, Math.floor(s.length / 2000))
  const line = (k: "presenceScore" | "motionScore") =>
    s
      .filter((_, i) => i % step === 0)
      .map(
        (r, i) =>
          `${i ? "L" : "M"}${x(r.hostMs).toFixed(1)},${y(r[k] ?? 0).toFixed(1)}`
      )
      .join("")
  const bands: string[] = []
  let from: number | null = null
  for (const r of [
    ...s,
    { hostMs: t1, decision: "END" } as unknown as SeriesRow,
  ]) {
    if (r.decision === "INTRUSION") from ??= r.hostMs
    else if (from !== null) {
      bands.push(
        `<rect x="${x(from).toFixed(1)}" y="${T}" width="${Math.max(1, x(r.hostMs) - x(from)).toFixed(1)}" height="${H - T - B}" fill="#e11d48" opacity="0.15"/>`
      )
      from = null
    }
  }
  const shade = (ws: Window[], color: string) =>
    ws.map(
      (w) =>
        `<rect x="${x(w.from).toFixed(1)}" y="${H - B}" width="${Math.max(1, x(w.to) - x(w.from)).toFixed(1)}" height="6" fill="${color}"><title>${w.kind}</title></rect>`
    )
  const marks = a.session.events
    .filter((e) =>
      [
        "enter",
        "exit",
        "hold_start",
        "calibration",
        "calibration_done",
      ].includes(e.type)
    )
    .map((e) => {
      const color =
        e.type === "enter"
          ? "#16a34a"
          : e.type === "exit"
            ? "#2563eb"
            : e.type === "hold_start"
              ? "#a16207"
              : "#737373"
      const lbl = e.data.position ? `${e.type} ${e.data.position}` : e.type
      return `<line x1="${x(e.hostMs).toFixed(1)}" x2="${x(e.hostMs).toFixed(1)}" y1="${T}" y2="${H - B}" stroke="${color}" stroke-width="1"><title>${lbl}</title></line>`
    })
  const ticks: string[] = []
  const span = (t1 - t0) / 1000
  const every = span > 1800 ? 300 : span > 600 ? 60 : 30
  for (let sec = 0; sec <= span; sec += every)
    ticks.push(
      `<text x="${x(t0 + sec * 1000).toFixed(1)}" y="${H - 8}" font-size="10" text-anchor="middle" fill="#737373">${Math.round(sec / 60)} min</text>`
    )
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" font-family="sans-serif">
<rect width="${W}" height="${H}" fill="#fff"/>
<text x="${L}" y="18" font-size="12" fill="#111">${a.session.id}: wynik obecności (pomarańczowy), ruchu (fioletowy), próg 1; tło czerwone = INTRUSION; linie: wejście (zielona), stanie (brązowa), wyjście (niebieska), kalibracja (szara)</text>
${bands.join("\n")}
${shade(a.interference, "#f59e0b").join("\n")}
${shade(a.foreign, "#8b5cf6").join("\n")}
<line x1="${L}" x2="${W - R}" y1="${y(1)}" y2="${y(1)}" stroke="#111" stroke-dasharray="4 3" stroke-width="1"/>
<text x="${L - 4}" y="${y(1) + 3}" font-size="10" text-anchor="end" fill="#111">1</text>
<text x="${L - 4}" y="${y(YMAX) + 3}" font-size="10" text-anchor="end" fill="#111">≥${YMAX}</text>
${marks.join("\n")}
<path d="${line("motionScore")}" fill="none" stroke="#7c3aed" stroke-width="1" opacity="0.7"/>
<path d="${line("presenceScore")}" fill="none" stroke="#ea580c" stroke-width="1.2"/>
${ticks.join("\n")}
</svg>
`
}
