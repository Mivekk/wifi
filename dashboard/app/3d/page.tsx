import type { Metadata } from "next"

import { Dashboard3D } from "@/components/dashboard-3d/dashboard-3d"

export const metadata: Metadata = {
  title: "CSI Sensing · 3D",
  description: "Wykrywanie obecności i ruchu z CSI z ESP32 w widoku 3D",
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { sim, q } = await searchParams
  // /3d?sim albo /3d?sim=14 (start symulacji od 14. sekundy scenariusza)
  const start = typeof sim === "string" ? Number(sim) || 0 : 0
  // /3d?q=1 (wysoka) … /3d?q=3 (niska): wymuszona jakość renderu, np. na słabszym laptopie do pokazu
  const quality =
    typeof q === "string" && /^[123]$/.test(q) ? Number(q) - 1 : undefined
  return (
    <Dashboard3D sim={sim === undefined ? null : start} quality={quality} />
  )
}
