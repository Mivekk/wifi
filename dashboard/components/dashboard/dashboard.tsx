"use client"

import * as React from "react"
import {
  ActivityIcon,
  RadioTowerIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  WifiIcon,
  WifiOffIcon,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { MotionChart, Spectrum, Waterfall } from "@/components/dashboard/charts"
import { TestCard } from "@/components/dashboard/test-card"
import { useCsiStream } from "@/hooks/use-csi-stream"
import { cn } from "@/lib/utils"

export function Dashboard() {
  const { tick, online, history } = useCsiStream()
  const status = tick?.status
  const stats = tick?.stats
  const motion = tick?.motion
  const connected = online && !!status?.connected
  const calibrated = !!status?.calibrated
  const alarm = !!motion?.alarm
  // Brak ramek od nadajnika to nie „spokój”: czujnik nic nie widzi (odłączony albo zagłuszony).
  const noData = connected && !!status?.txMac && stats?.rate === 0

  return (
    <main className="mx-auto flex min-h-svh max-w-6xl flex-col gap-4 p-4 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-medium tracking-tight">CSI Sensing</h1>
          <p className="font-mono text-xs text-muted-foreground">
            {status?.port ?? "—"} · kanał {stats?.channel ?? "—"} · nadajnik{" "}
            {status?.txMac ?? "szukam…"}
            {stats && Object.keys(stats.types).length > 0
              ? ` · ${Object.entries(stats.types)
                  .map(([type, n]) => `${type} ${n}/s`)
                  .join(" · ")}`
              : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="gap-1.5 font-mono">
            <span
              className={cn(
                "size-1.5 rounded-full",
                connected ? "bg-emerald-400" : "bg-rose-500"
              )}
            />
            {connected ? "połączono" : (status?.error ?? "brak połączenia")}
          </Badge>
          <Button
            size="sm"
            variant="outline"
            disabled={!connected || status?.calibrating || tick?.test.running}
            onClick={() => fetch("/api/calibrate", { method: "POST" })}
          >
            {status?.calibrating
              ? "Kalibruję… nie ruszaj się"
              : "Kalibruj pustą strefę"}
          </Button>
        </div>
      </header>

      <section className="grid gap-4 md:grid-cols-4">
        <Card
          className={cn(
            "transition-colors md:col-span-1",
            alarm && "bg-rose-500/10 ring-rose-500/40"
          )}
        >
          <CardHeader>
            <CardDescription>Strefa</CardDescription>
            <CardTitle className="flex items-center gap-2 text-xl">
              {noData ? (
                <WifiOffIcon className="size-5 text-amber-400" />
              ) : alarm ? (
                <ShieldAlertIcon className="size-5 text-rose-400" />
              ) : (
                <ShieldCheckIcon className="size-5 text-emerald-400" />
              )}
              {noData
                ? "brak danych"
                : !calibrated
                  ? "kalibracja"
                  : alarm
                    ? "ruch wykryty"
                    : "spokój"}
            </CardTitle>
          </CardHeader>
          <CardContent className="font-mono text-xs text-muted-foreground">
            wynik {motion?.score?.toFixed(2) ?? "—"} / próg 1.00
            <br />
            kształt {motion?.channels.amp?.toFixed(2) ?? "—"} · moc{" "}
            {motion?.channels.rssi?.toFixed(2) ?? "—"}
          </CardContent>
        </Card>
        <Stat
          icon={<WifiIcon />}
          label="Pakiety od nadajnika"
          value={stats ? `${stats.rate}` : "—"}
          unit="pkt/s"
        />
        <Stat
          icon={<RadioTowerIcon />}
          label="RSSI / szum"
          value={stats?.rssi != null ? `${stats.rssi}` : "—"}
          unit={stats?.noiseFloor != null ? `/ ${stats.noiseFloor} dBm` : "dBm"}
        />
        <Stat
          icon={<ActivityIcon />}
          label="Odrzucone ramki"
          value={stats ? `${stats.foreignRate}` : "—"}
          unit={`obce/s · razem ${stats?.foreignTotal ?? 0}`}
        />
      </section>

      <TestCard test={tick?.test} disabled={!connected || !calibrated} />

      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-medium">Wskaźnik ruchu</CardTitle>
          <CardDescription>
            Większy z dwóch kanałów: zmiany kształtu kanału (PCA) i mocy (RSSI)
            w oknie 2 s, odniesiony do progu z kalibracji · ostatnie 30 s
          </CardDescription>
        </CardHeader>
        <CardContent className="h-44">
          <MotionChart
            history={history}
            version={tick}
            calibrated={calibrated}
          />
        </CardContent>
      </Card>

      <section className="grid gap-4 md:grid-cols-3">
        <Card className="md:col-span-2">
          <CardHeader>
            <CardTitle className="text-sm font-medium">Wodospad CSI</CardTitle>
            <CardDescription>
              52 podnośne × ostatnie 10 s · amplituda znormalizowana
            </CardDescription>
          </CardHeader>
          <CardContent className="h-56">
            <div className="h-full overflow-hidden rounded-md">
              <Waterfall history={history} version={tick} />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-medium">Profil kanału</CardTitle>
            <CardDescription>
              teraz vs. pusta strefa (przerywana)
            </CardDescription>
          </CardHeader>
          <CardContent className="h-56">
            <Spectrum
              history={history}
              baseline={tick?.baseline ?? null}
              version={tick}
            />
          </CardContent>
        </Card>
      </section>
    </main>
  )
}

function Stat({
  icon,
  label,
  value,
  unit,
}: {
  icon: React.ReactNode
  label: string
  value: string
  unit: string
}) {
  return (
    <Card>
      <CardHeader>
        <CardDescription className="flex items-center gap-1.5 [&_svg]:size-3.5">
          {icon}
          {label}
        </CardDescription>
        <CardTitle className="font-mono text-xl tabular-nums">
          {value}{" "}
          <span className="text-xs font-normal text-muted-foreground">
            {unit}
          </span>
        </CardTitle>
      </CardHeader>
    </Card>
  )
}
