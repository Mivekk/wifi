"use client"

import * as React from "react"
import { CircleIcon, RadarIcon, SquareIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import type { Tick } from "@/lib/csi/engine"
import {
  INTERFERENCES,
  POSITIONS,
  TRIAL_TYPES,
  type LabelData,
  type LabelType,
} from "@/lib/csi/labels"
import { cn } from "@/lib/utils"

// Panel sesji pomiarowej (RnD-plan3, sekcja 6): start/stop nagrania, etykiety prób i zakłóceń, skan kanałów.
// Skróty dla osoby przy laptopie (nie działają w polach tekstowych):
// T próba start · E wszedł · S stoi · X wyszedł · N koniec próby · O obca osoba (przełącznik) · I zakłócenie
// (przełącznik) · L światło (przełącznik) · A alert pociągu (uzbrojenie).

const DECISION_STYLE: Record<string, string> = {
  INTRUSION: "bg-rose-500/15 text-rose-300 ring-rose-500/40",
  CLEAR: "bg-emerald-500/10 text-emerald-300 ring-emerald-500/30",
  BLIND: "bg-amber-500/10 text-amber-300 ring-amber-500/30",
  DISARMED: "bg-muted text-muted-foreground ring-border",
}

const DECISION_TEXT: Record<string, string> = {
  INTRUSION: "INTRUZ",
  CLEAR: "CZYSTO",
  BLIND: "ŚLEPY (brak kalibracji)",
  DISARMED: "ROZBROJONY",
}

export function SessionPanel({ tick }: { tick: Tick | null }) {
  const session = tick?.status.session
  const decision = tick?.decision
  const [exp, setExp] = React.useState("EXP-01")
  const [label, setLabel] = React.useState("")
  const [place, setPlace] = React.useState("salka")
  const [position, setPosition] = React.useState<string>("P1")
  const [trialType, setTrialType] = React.useState<string>("stand")
  const [trial, setTrial] = React.useState(1)
  const [interference, setInterference] = React.useState<string>(
    INTERFERENCES[0]
  )
  const [interfering, setInterfering] = React.useState(false)
  const [foreign, setForeign] = React.useState(false)
  const [lightOn, setLightOn] = React.useState(true)
  const [last, setLast] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)

  const send = React.useCallback(
    async (type: LabelType, extra: LabelData = {}) => {
      const body = { type, source: "key", ...extra }
      const res = await fetch("/api/label", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(json.error ?? `błąd ${res.status}`)
        return
      }
      setError(null)
      const time = new Date(json.host_ms).toLocaleTimeString("pl-PL")
      setLast(
        `${time} ${type}${extra.position ? ` ${extra.position}` : ""}${extra.trial !== undefined ? ` #${extra.trial}` : ""}${json.session ? "" : " (bez sesji: tylko czarna skrzynka)"}`
      )
    },
    []
  )

  const trialLabel = React.useCallback(
    (): LabelData => ({
      position: position as LabelData["position"],
      trial,
      trial_type: trialType as LabelData["trial_type"],
    }),
    [position, trial, trialType]
  )

  const actions = React.useMemo(
    () => ({
      t: () => send("trial_start", trialLabel()),
      e: () => send("enter", trialLabel()),
      s: () => send("hold_start", trialLabel()),
      x: () => send("exit", trialLabel()),
      n: () => {
        send("trial_end", trialLabel())
        setTrial((n) => n + 1)
      },
      o: () => {
        send(foreign ? "foreign_person_stop" : "foreign_person_start")
        setForeign(!foreign)
      },
      i: () => {
        send(interfering ? "interference_stop" : "interference_start", {
          interference: interference as LabelData["interference"],
        })
        setInterfering(!interfering)
      },
      l: () => {
        send("lighting", { lighting: lightOn ? "off" : "on" })
        setLightOn(!lightOn)
      },
      a: () => send(decision?.armed ? "disarm" : "arm"),
    }),
    [send, trialLabel, foreign, interfering, interference, lightOn, decision]
  )

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return
      const el = e.target as HTMLElement | null
      if (el && ["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName)) return
      const fn = actions[e.key.toLowerCase() as keyof typeof actions]
      if (!fn) return
      e.preventDefault()
      fn()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [actions])

  async function toggleSession() {
    setBusy(true)
    try {
      const res = await fetch("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          session?.active
            ? { action: "stop" }
            : { action: "start", exp, label, meta: { place } }
        ),
      })
      const json = await res.json().catch(() => ({}))
      setError(res.ok ? null : (json.error ?? `błąd ${res.status}`))
      if (res.ok && !session?.active) setTrial(1)
      if (res.ok && session?.active) setLast(`zapisano ${json.dir}`)
    } finally {
      setBusy(false)
    }
  }

  async function scan() {
    setBusy(true)
    try {
      const res = await fetch("/api/scan", { method: "POST" })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) return setError(json.error ?? `błąd ${res.status}`)
      setError(null)
      const lines = String(json.text).trim().split("\n").filter(Boolean)
      setLast(
        `skan: ${lines.length} sieci${json.file ? ` → ${json.file}` : " (bez sesji, nie zapisano)"}`
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-sm font-medium">
          Sesja pomiarowa
          {session?.active ? (
            <Badge variant="outline" className="gap-1.5 font-mono">
              <CircleIcon className="size-2 fill-rose-500 text-rose-500" />
              {session.id} · {formatTime(session.elapsedS)} ·{" "}
              {(session.bytes / 1e6).toFixed(1)} MB
            </Badge>
          ) : (
            <Badge variant="outline" className="font-mono">
              nie nagrywa
            </Badge>
          )}
          <span
            className={cn(
              "ml-auto rounded-md px-2 py-0.5 font-mono text-xs ring-1",
              DECISION_STYLE[decision?.state ?? "BLIND"]
            )}
          >
            {DECISION_TEXT[decision?.state ?? "BLIND"]}
            {decision?.reason ? ` · ${decision.reason}` : ""}
          </span>
        </CardTitle>
        <CardDescription>
          Skróty: T próba · E wszedł · S stoi · X wyszedł · N koniec próby · O
          obca osoba · I zakłócenie · L światło · A alert pociągu. Po starcie
          sesji skalibruj pustą strefę (kalibracja musi być w nagraniu).
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-xs">
        <div className="flex flex-wrap items-end gap-2">
          <Field label="EXP">
            <input
              className={INPUT}
              value={exp}
              disabled={session?.active}
              onChange={(e) => setExp(e.target.value)}
            />
          </Field>
          <Field label="etykieta">
            <input
              className={INPUT}
              value={label}
              placeholder="np. proba1"
              disabled={session?.active}
              onChange={(e) => setLabel(e.target.value)}
            />
          </Field>
          <Field label="miejsce">
            <select
              className={INPUT}
              value={place}
              disabled={session?.active}
              onChange={(e) => setPlace(e.target.value)}
            >
              <option value="salka">salka</option>
              <option value="poza-sala">poza salą</option>
              <option value="sala-demo">sala demo</option>
            </select>
          </Field>
          <Button
            size="sm"
            variant={session?.active ? "destructive" : "outline"}
            disabled={busy || !exp.trim()}
            onClick={toggleSession}
          >
            {session?.active ? (
              <>
                <SquareIcon /> Zatrzymaj sesję
              </>
            ) : (
              <>
                <CircleIcon /> Start sesji
              </>
            )}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={scan}>
            <RadarIcon /> Skan kanałów
          </Button>
          <Button
            size="sm"
            variant={decision?.armed ? "secondary" : "outline"}
            onClick={actions.a}
          >
            Alert pociągu: {decision?.armed ? "włączony" : "wyłączony"} (A)
          </Button>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <Field label="pozycja">
            <select
              className={INPUT}
              value={position}
              onChange={(e) => setPosition(e.target.value)}
            >
              {POSITIONS.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </Field>
          <Field label="typ próby">
            <select
              className={INPUT}
              value={trialType}
              onChange={(e) => setTrialType(e.target.value)}
            >
              {TRIAL_TYPES.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </Field>
          <Field label="nr próby">
            <input
              className={cn(INPUT, "w-16")}
              type="number"
              min={0}
              value={trial}
              onChange={(e) => setTrial(Number(e.target.value) || 0)}
            />
          </Field>
          <Button size="sm" variant="outline" onClick={actions.t}>
            Próba (T)
          </Button>
          <Button size="sm" variant="outline" onClick={actions.e}>
            Wszedł (E)
          </Button>
          <Button size="sm" variant="outline" onClick={actions.s}>
            Stoi (S)
          </Button>
          <Button size="sm" variant="outline" onClick={actions.x}>
            Wyszedł (X)
          </Button>
          <Button size="sm" variant="outline" onClick={actions.n}>
            Koniec (N)
          </Button>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <Field label="zakłócenie">
            <select
              className={INPUT}
              value={interference}
              disabled={interfering}
              onChange={(e) => setInterference(e.target.value)}
            >
              {INTERFERENCES.map((i) => (
                <option key={i}>{i}</option>
              ))}
            </select>
          </Field>
          <Button
            size="sm"
            variant={interfering ? "destructive" : "outline"}
            onClick={actions.i}
          >
            {interfering ? "Zakłócenie stop (I)" : "Zakłócenie start (I)"}
          </Button>
          <Button
            size="sm"
            variant={foreign ? "destructive" : "outline"}
            onClick={actions.o}
          >
            {foreign ? "Obca osoba odeszła (O)" : "Obca osoba obok (O)"}
          </Button>
          <Button size="sm" variant="outline" onClick={actions.l}>
            Światło: {lightOn ? "on" : "off"} (L)
          </Button>
          <span className="font-mono text-muted-foreground">
            obce ramki (firmware) {tick?.stats.foreignDroppedRate ?? 0}/s ·
            straty {tick?.stats.lost ?? 0}/s · max przerwa{" "}
            {tick?.stats.maxGapMs ?? 0} ms
          </span>
        </div>

        {(last || error) && (
          <p
            className={cn(
              "font-mono",
              error ? "text-rose-400" : "text-muted-foreground"
            )}
          >
            {error ?? last}
          </p>
        )}
      </CardContent>
    </Card>
  )
}

const INPUT =
  "h-7 rounded-md border border-input bg-background px-2 font-mono text-xs disabled:opacity-60"

function Field({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <label className="flex flex-col gap-1 text-muted-foreground">
      {label}
      {children}
    </label>
  )
}

function formatTime(s: number) {
  const m = Math.floor(s / 60)
  return `${m}:${String(s % 60).padStart(2, "0")}`
}
