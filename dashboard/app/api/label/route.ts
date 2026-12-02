import { randomUUID } from "node:crypto"

import { parseLabel } from "@/lib/csi/labels"
import { csiEngine } from "@/lib/csi/server"

/**
 * Etykieta zdarzenia: { type, position?, trial?, trial_type?, source?, interference?, lighting?, note? }
 * (lib/csi/labels.ts). Zapis do events.csv trwającej sesji i do czarnej skrzynki.
 */
export async function POST(request: Request) {
  const parsed = parseLabel(await request.json().catch(() => null))
  if ("error" in parsed)
    return Response.json({ error: parsed.error }, { status: 400 })
  const id = randomUUID()
  const at = csiEngine.label(parsed.type, { id, ...parsed.data })
  return Response.json({
    ok: true,
    id,
    session: csiEngine.sessionStatus().active,
    ...at,
  })
}
