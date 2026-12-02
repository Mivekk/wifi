"use client"

import * as React from "react"
import Link from "next/link"
import {
  ActivityIcon,
  PersonStandingIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  WifiIcon,
  WifiOffIcon,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { ActivityCard } from "@/components/dashboard/activity"
import { ScoreChart, Spectrum, Waterfall } from "@/components/dashboard/charts"
import { FresnelTable } from "@/components/dashboard/fresnel"
import {
  CalibrateButton,
  CalibrationBanner,
} from "@/components/dashboard/calibration"
import { SessionPanel } from "@/components/dashboard/session"
import { ZoneMap } from "@/components/dashboard/zone-map"
import { useCsiStream } from "@/hooks/use-csi-stream"
import { cn } from "@/lib/utils"
import { describePosition, MIN_CONFIDENCE } from "@/lib/csi/zone"

export function Dashboard() {
  const { tick, online, history } = useCsiStream()
  const status = tick?.status
  const stats = tick?.stats
  const motion = tick?.motion
  const presence = tick?.presence
  const connected = online && !!status?.connected
  const calibrated = !!status?.calibrated
  const alarm = !!motion?.alarm
  const present = !!presence?.present
  // Brak ramek, utracony odbiornik albo zerwany strumień to nie „spokój”: czujnik nic nie widzi.
  const noData = !connected || (!!status?.txMac && stats?.rate === 0)
  const state = (active: string, idle: string) =>
    noData
      ? "brak danych"
      : !calibrated || status?.calibration
        ? "kalibracja"
        : active || idle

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
          <CalibrateButton status={status} connected={connected && !noData} />
          <Link
            href="/3d"
            className={buttonVariants({ size: "sm", variant: "ghost" })}
          >
            Widok 3D
          </Link>
        </div>
      </header>

      <CalibrationBanner status={status} connected={connected} />

      <SessionPanel tick={tick} />

      <section className="grid gap-4 sm:grid-cols-2 md:grid-cols-4">
        <Card
          className={cn(
            "transition-colors",
            alarm && !noData && "bg-rose-500/10 ring-rose-500/40"
          )}
        >
          <CardHeader>
            <CardDescription>Ruch</CardDescription>
            <CardTitle className="flex items-center gap-2 text-xl">
              {noData ? (
                <WifiOffIcon className="size-5 text-amber-400" />
              ) : alarm ? (
                <ShieldAlertIcon className="size-5 text-rose-400" />
              ) : (
                <ShieldCheckIcon className="size-5 text-emerald-400" />
              )}
              {state(alarm ? "ruch wykryty" : "", "spokój")}
            </CardTitle>
          </CardHeader>
          <CardContent className="font-mono text-xs text-muted-foreground">
            wynik {motion?.score?.toFixed(2) ?? "—"} / próg 1.00
            <br />
            kształt {motion?.channels.amp?.toFixed(2) ?? "—"} · moc{" "}
            {motion?.channels.rssi?.toFixed(2) ?? "—"} · faza{" "}
            {motion?.channels.phase?.toFixed(2) ?? "—"}
          </CardContent>
        </Card>
        <Card
          className={cn(
            "transition-colors",
            present && !noData && "bg-amber-500/10 ring-amber-500/40"
          )}
        >
          <CardHeader>
            <CardDescription>Obecność (statyka)</CardDescription>
            <CardTitle className="flex items-center gap-2 text-xl">
              {noData ? (
                <WifiOffIcon className="size-5 text-amber-400" />
              ) : (
                <PersonStandingIcon
                  className={cn(
                    "size-5",
                    present ? "text-amber-400" : "text-muted-foreground"
                  )}
                />
              )}
              {state(present ? "obiekt w strefie" : "", "pusto")}
            </CardTitle>
          </CardHeader>
          <CardContent className="font-mono text-xs text-muted-foreground">
            wynik {presence?.score?.toFixed(2) ?? "—"} / próg 1.00
            <br />
            {present &&
            presence?.estimate &&
            presence.estimate.confidence >= MIN_CONFIDENCE ? (
              <>
                {describePosition(
                  presence.estimate,
                  presence.estimate.ambiguous
                )}
                <br />
              </>
            ) : null}
            kształt {fmt(presence?.channels.shape)} · moc{" "}
            {fmt(presence?.channels.rssi)}
            {presence?.channels.rate != null
              ? ` · MCS ${fmt(presence.channels.rate)}`
              : ""}
            <br />
            <span className="opacity-60">
              tylko podgląd: mikroruch {fmt(presence?.channels.micro)}
              {presence?.channels.anchor != null
                ? ` · odcisk ${fmt(presence.channels.anchor)}`
                : ""}
            </span>
          </CardContent>
        </Card>
        <Stat
          icon={<WifiIcon />}
          label="Nadajnik"
          value={stats ? `${stats.rate}` : "—"}
          unit={`pkt/s · RSSI ${stats?.rssi ?? "—"} dBm`}
        />
        <Stat
          icon={<ActivityIcon />}
          label="Odrzucone ramki"
          value={
            stats ? `${stats.foreignRate + stats.foreignDroppedRate}` : "—"
          }
          unit={`obce/s (firmware ${stats?.foreignDroppedRate ?? 0}) · uszkodzone ${stats?.rejectedRate ?? 0}/s · ponowienia ${stats?.retryRate ?? 0}/s · straty ${stats?.lost ?? 0}/s`}
        />
      </section>

      <section className="grid gap-4 md:grid-cols-3">
        <div className="flex flex-col gap-4 md:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm font-medium">
                Wskaźnik ruchu
              </CardTitle>
              <CardDescription>
                Zmiany kształtu kanału (PCA) i mocy (RSSI) w oknie 2 s,
                odniesione do progu z kalibracji · ostatnie 30 s
              </CardDescription>
            </CardHeader>
            <CardContent className="h-36">
              <ScoreChart
                history={history}
                series="scores"
                version={tick}
                calibrated={calibrated}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-sm font-medium">
                Obecność (statyka)
              </CardTitle>
              <CardDescription>
                Największy z kanałów: zmiana kształtu kanału i RSSI względem
                pustej strefy (3 s); przy firmware ze zmienną prędkością także
                wzrost MCS nadajnika · ostatnie 30 s
              </CardDescription>
            </CardHeader>
            <CardContent className="h-36">
              <ScoreChart
                history={history}
                series="presence"
                version={tick}
                calibrated={calibrated}
              />
            </CardContent>
          </Card>
        </div>
        <ZoneMap
          presence={presence}
          calibrated={calibrated}
          busy={!!status?.calibrating || noData}
        />
      </section>

      <ActivityCard
        activity={tick?.activity}
        alarm={alarm}
        calibrated={calibrated && !status?.calibration}
        noData={noData}
      />

      <FresnelTable channel={stats?.channel ?? null} />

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

function fmt(x: number | null | undefined) {
  return x == null ? "—" : x.toFixed(2)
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
