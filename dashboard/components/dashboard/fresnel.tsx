"use client"

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"

// Pierwsza strefa Fresnela łącza nadajnik–odbiornik: elipsoida, w której ciało człowieka najsilniej zmienia CSI.
// Promień w punkcie odległym o d1 od nadajnika i d2 od odbiornika: r = √(λ·d1·d2 / (d1 + d2)),
// największy w połowie łącza: r = √(λ·d) / 2. λ z częstotliwości środkowej kanału 2,4 GHz (kanał n: 2407 + 5n MHz,
// kanał 14: 2484 MHz). Szerokość strefy = 2r.

const C = 299_792_458
const DISTANCES = Array.from({ length: 16 }, (_, i) => i)

function wavelength(channel: number) {
  const mhz = channel === 14 ? 2484 : 2407 + 5 * channel
  return C / (mhz * 1e6)
}

/** promień pierwszej strefy w odległości `x` od jednej z płytek, dla łącza długości `d` (m) */
function radius(lambda: number, d: number, x: number) {
  if (d <= 0 || x <= 0 || x >= d) return 0
  return Math.sqrt((lambda * x * (d - x)) / d)
}

const cm = (m: number) => `${Math.round(m * 100)}`

export function FresnelTable({ channel }: { channel: number | null }) {
  const ch = channel ?? 13
  const lambda = wavelength(ch)
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-medium">
          Szerokość strefy Fresnela
        </CardTitle>
        <CardDescription>
          Pierwsza strefa dla łącza o długości 0–15 m (kanał {ch}, λ ={" "}
          {(lambda * 100).toFixed(2)} cm). Tu ciało najsilniej zmienia CSI; poza
          nią czułość szybko spada. Szerokość = 2 × promień, w cm.
        </CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full font-mono text-xs tabular-nums">
          <thead className="text-muted-foreground">
            <tr className="text-right">
              <th className="pb-1 text-left font-normal">długość łącza [m]</th>
              <th className="pb-1 font-normal">w połowie</th>
              <th className="pb-1 font-normal">1/4 długości</th>
              <th className="pb-1 font-normal">0,5 m od płytki</th>
              <th className="pb-1 font-normal">1 m od płytki</th>
            </tr>
          </thead>
          <tbody>
            {DISTANCES.map((d) => (
              <tr key={d} className="text-right">
                <td className="py-0.5 text-left">{d}</td>
                <td className="py-0.5 text-foreground">
                  {cm(2 * radius(lambda, d, d / 2))}
                </td>
                <td className="py-0.5">{cm(2 * radius(lambda, d, d / 4))}</td>
                <td className="py-0.5">
                  {d > 0.5 ? cm(2 * radius(lambda, d, 0.5)) : "—"}
                </td>
                <td className="py-0.5">
                  {d > 1 ? cm(2 * radius(lambda, d, 1)) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  )
}
