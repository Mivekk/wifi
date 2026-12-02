import { csiEngine } from "@/lib/csi/server"

// Strumień Server-Sent Events z danymi CSI (~10 paczek/s).
export async function GET(request: Request) {
  const encoder = new TextEncoder()
  let unsubscribe = () => {}

  const stream = new ReadableStream({
    start(controller) {
      // Klient mógł się rozłączyć, zanim strumień wystartował: bez tej kontroli subskrypcja wisiałaby na zawsze.
      if (request.signal.aborted) {
        controller.close()
        return
      }
      unsubscribe = csiEngine.subscribe((tick) => {
        try {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(tick)}\n\n`)
          )
        } catch {
          unsubscribe()
        }
      })
      request.signal.addEventListener("abort", () => {
        unsubscribe()
        controller.close()
      })
    },
    cancel() {
      unsubscribe()
    },
  })

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  })
}
