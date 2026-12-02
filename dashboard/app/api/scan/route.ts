import { execFile } from "node:child_process"
import { promisify } from "node:util"

import { csiEngine } from "@/lib/csi/server"

const run = promisify(execFile)

/**
 * Skan kanałów 2,4 GHz przez nmcli (bez powłoki): kto nadaje na naszym kanale przed i po teście.
 * W trakcie sesji wynik trafia do scan-<n>.txt i do meta.json. Ciało (opcjonalne): { note: "przed EXP-02" }.
 */
export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}))
  const note =
    typeof body?.note === "string" ? body.note.slice(0, 200) : undefined
  try {
    const { stdout } = await run(
      "nmcli",
      [
        "-t",
        "-f",
        "SSID,CHAN,FREQ,SIGNAL",
        "dev",
        "wifi",
        "list",
        "--rescan",
        "yes",
      ],
      { timeout: 30_000 }
    )
    const file = csiEngine.saveScan(stdout, note)
    return Response.json({ ok: true, file, text: stdout })
  } catch (err) {
    return Response.json(
      { error: `nmcli: ${(err as Error).message}` },
      { status: 500 }
    )
  }
}
