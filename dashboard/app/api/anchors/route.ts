import { csiEngine } from "@/lib/csi/server"

/**
 * Odciski punktów mapy: { "action": "learn", "x": 0..1, "y": 0..1 }, { "action": "clear" },
 * nauka po trasie: { "action": "route" } i { "action": "route_stop" }.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== "object") {
    return Response.json({ error: "oczekiwano obiektu JSON" }, { status: 400 })
  }
  if (body.action === "learn") {
    const x = Number(body.x)
    const y = Number(body.y)
    if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) {
      return Response.json(
        { error: "x i y muszą być w zakresie 0..1" },
        { status: 400 }
      )
    }
    const error = csiEngine.learnAnchor(x, y)
    if (error) return Response.json({ error }, { status: 409 })
  } else if (body.action === "clear") {
    csiEngine.clearAnchors()
  } else if (body.action === "route") {
    const error = csiEngine.startRoute()
    if (error) return Response.json({ error }, { status: 409 })
  } else if (body.action === "route_stop") {
    csiEngine.stopRoute()
  } else {
    return Response.json({ error: "nieznana akcja" }, { status: 400 })
  }
  return Response.json({ ok: true })
}
