import { csiEngine } from "@/lib/csi/server"

/** Status sesji pomiarowej. */
export async function GET() {
  return Response.json(csiEngine.sessionStatus())
}

/**
 * { action: "start", exp: "EXP-01", label: "salka", meta: { place, boards, ... } } albo { action: "stop" }.
 * Dane trafiają do data/sessions/<data>_<EXP>_<etykieta>/ (lib/csi/session.ts).
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== "object")
    return Response.json({ error: "oczekiwano obiektu JSON" }, { status: 400 })
  if (body.action === "start") {
    const exp = typeof body.exp === "string" ? body.exp.trim() : ""
    if (!exp) return Response.json({ error: "podaj exp" }, { status: 400 })
    const error = csiEngine.startSession({
      exp,
      label: typeof body.label === "string" ? body.label.trim() : "",
      meta: body.meta && typeof body.meta === "object" ? body.meta : undefined,
    })
    if (error) return Response.json({ error }, { status: 409 })
    return Response.json(csiEngine.sessionStatus())
  }
  if (body.action === "stop") {
    const done = await csiEngine.stopSession()
    if (!done)
      return Response.json({ error: "Żadna sesja nie trwa." }, { status: 409 })
    return Response.json({ ok: true, ...done })
  }
  return Response.json({ error: "nieznana akcja" }, { status: 400 })
}
