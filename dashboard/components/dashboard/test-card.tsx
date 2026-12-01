"use client"

import * as React from "react"

import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import type { TestStatus } from "@/lib/csi/engine"
import { PROTOCOL_SECONDS } from "@/lib/csi/protocol"
import { cn } from "@/lib/utils"

/** Test z instrukcjami: kroki prowadzi serwer, tu tylko wyświetlamy i dajemy sygnał dźwiękowy przy zmianie. */
export function TestCard({
  test,
  disabled,
}: {
  test: TestStatus | undefined
  disabled: boolean
}) {
  const audio = React.useRef<AudioContext | null>(null)
  const phase = test?.running ? `${test.index}:${test.settling}` : null
  const lastPhase = React.useRef<string | null>(null)

  React.useEffect(() => {
    if (phase && phase !== lastPhase.current && audio.current) {
      // Wysoki ton = zaczyna się pomiar, niski = przejdź na nową pozycję.
      beep(audio.current, test?.settling ? 440 : 880)
    }
    lastPhase.current = phase
  }, [phase, test?.settling])

  const start = () => {
    // AudioContext musi powstać w obsłudze kliknięcia (polityka autoodtwarzania).
    audio.current ??= new AudioContext()
    fetch("/api/test", {
      method: "POST",
      body: JSON.stringify({ action: "start" }),
    })
  }
  const stop = () =>
    fetch("/api/test", {
      method: "POST",
      body: JSON.stringify({ action: "stop" }),
    })

  return (
    <Card className={cn(test?.running && "ring-sky-400/40")}>
      <CardHeader>
        <CardTitle className="text-sm font-medium">Test detekcji</CardTitle>
        <CardDescription>
          {test?.running
            ? `Krok ${test.index + 1}/${test.total} · nagrywam do ${test.file}`
            : `≈${Math.round(PROTOCOL_SECONDS / 60)} min: kalibracja, ruch przy nadajniku, między płytkami, przy odbiorniku, pusta strefa`}
        </CardDescription>
        <CardAction>
          {test?.running ? (
            <Button size="sm" variant="outline" onClick={stop}>
              Przerwij
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={start}
            >
              Uruchom test
            </Button>
          )}
        </CardAction>
      </CardHeader>
      {test?.running ? (
        <CardContent className="flex items-end justify-between gap-4">
          <div>
            <p className="text-xs text-muted-foreground">
              {test.settling ? "Przygotuj się" : test.title}
            </p>
            <p className="text-2xl font-medium tracking-tight">
              {test.instruction}
            </p>
          </div>
          <p className="font-mono text-4xl tabular-nums">{test.remainingS}</p>
        </CardContent>
      ) : test?.results ? (
        <CardContent>
          <Results test={test} />
        </CardContent>
      ) : null}
    </Card>
  )
}

function Results({ test }: { test: TestStatus }) {
  return (
    <div className="flex flex-col gap-2">
      <table className="w-full text-left font-mono text-xs tabular-nums">
        <thead className="text-muted-foreground">
          <tr>
            <th className="py-1 font-normal">Krok</th>
            <th className="py-1 font-normal">Czas z alarmem</th>
            <th className="py-1 font-normal">Mediana wyniku</th>
            <th className="py-1 font-normal">Reakcja</th>
            <th className="py-1 font-normal">Włączenia alarmu</th>
          </tr>
        </thead>
        <tbody>
          {test.results!.map((r) => {
            const empty = r.label === "empty"
            return (
              <tr key={r.label} className="border-t border-border/50">
                <td className="py-1 font-sans">{r.title}</td>
                <td
                  className={cn(
                    "py-1",
                    empty
                      ? r.alarmPct > 0 && "text-rose-400"
                      : r.alarmPct < 50 && "text-amber-400"
                  )}
                >
                  {r.alarmPct.toFixed(0)}%
                </td>
                <td className="py-1">{r.medianScore?.toFixed(2) ?? "—"}</td>
                <td className="py-1">
                  {r.reactionMs === null
                    ? "—"
                    : `${(r.reactionMs / 1000).toFixed(1)} s ${empty ? "do wygaszenia" : "do alarmu"}`}
                </td>
                <td
                  className={cn(
                    "py-1",
                    empty && r.alarmEvents > 0 && "text-rose-400"
                  )}
                >
                  {r.alarmEvents}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">
        {test.aborted ? "Test przerwany. " : ""}Nagranie: {test.file}
      </p>
    </div>
  )
}

function beep(ctx: AudioContext, frequency: number) {
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.frequency.value = frequency
  gain.gain.setValueAtTime(0.15, ctx.currentTime)
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25)
  osc.connect(gain).connect(ctx.destination)
  osc.start()
  osc.stop(ctx.currentTime + 0.25)
}
