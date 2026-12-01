import { frameType, type CsiFrame } from "./parse"

// Wybór ramek do analizy. Firmware podaje CSI z każdej odebranej ramki, więc:
// - ramki od innych nadawców (np. ESP32 innych zespołów na naszym kanale) są odrzucane,
// - z ramek naszego nadajnika bierzemy jeden typ: HT40 i legacy różnią się wzmocnieniem (~6 dB)
//   i profilem, więc ich mieszanie wygląda jak ruch.

const LOCK_FRAMES = 20
/** Gdy przez tyle czasu nie ma ramek zablokowanego typu, a nadajnik nadaje, wybieramy typ od nowa. */
const RELOCK_MS = 5000

export type Verdict = "accepted" | "foreign" | "other-type" | "locking"

export class FrameFilter {
  txMac: string | null
  frameType: string | null = null
  private counts = new Map<string, number>()
  private lastAccepted = 0

  constructor(
    txMac?: string,
    private readonly acceptAllTypes = false
  ) {
    this.txMac = txMac ?? null
  }

  classify(frame: CsiFrame, now: number): Verdict {
    if (this.txMac && frame.mac !== this.txMac) return "foreign"
    const type = frameType(frame)

    if (this.txMac && (this.acceptAllTypes || type === this.frameType)) {
      this.lastAccepted = now
      return "accepted"
    }
    if (this.txMac && this.frameType && now - this.lastAccepted < RELOCK_MS) {
      return "other-type"
    }

    // Blokada: pierwszy nadawca (i typ ramki), od którego przyjdzie LOCK_FRAMES ramek.
    if (this.txMac && this.frameType) this.frameType = null
    const key = `${frame.mac}|${type}`
    const count = (this.counts.get(key) ?? 0) + 1
    this.counts.set(key, count)
    if (count >= LOCK_FRAMES) {
      this.txMac = frame.mac
      this.frameType = type
      this.lastAccepted = now
      this.counts.clear()
    }
    return "locking"
  }
}
