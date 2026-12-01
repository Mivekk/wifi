import { csiEngine } from "@/lib/csi/engine"

// Strumień Server-Sent Events z danymi CSI (~10 paczek/s).
export async function GET(request: Request) {
  const encoder = new TextEncoder()
  let unsubscribe = () => {}

  const stream = new ReadableStream({
    start(controller) {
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
