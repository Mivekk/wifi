import { csiEngine } from "@/lib/csi/engine"

export async function POST() {
  csiEngine.calibrate()
  return Response.json({ ok: true })
}
