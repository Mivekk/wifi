import { csiEngine } from "@/lib/csi/server"

export async function POST() {
  const error = csiEngine.calibrate()
  if (error) return Response.json({ error }, { status: 409 })
  return Response.json({ ok: true })
}
