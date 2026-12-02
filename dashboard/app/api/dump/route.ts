import { csiEngine } from "@/lib/csi/server"

/** Zrzut czarnej skrzynki (ostatnie 5 min surowego CSI i zdarzeń) do data/dumps. */
export async function POST() {
  return Response.json({ file: csiEngine.dump() })
}
