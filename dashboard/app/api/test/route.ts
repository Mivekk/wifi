import { csiEngine } from "@/lib/csi/engine"

/** Start/stop testu z instrukcjami: { "action": "start" | "stop" } */
export async function POST(request: Request) {
  const { action } = await request.json()
  if (action === "start") csiEngine.startTest()
  else if (action === "stop") csiEngine.stopTest()
  else return Response.json({ error: "nieznana akcja" }, { status: 400 })
  return Response.json({ ok: true })
}
