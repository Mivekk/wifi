import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"

import { ReadlineParser, SerialPort } from "serialport"

import {
  comparisonFor,
  type Algorithm,
  type AlgorithmInfo,
} from "./algorithms"
import { MotionDetector } from "./detector"
import { FrameFilter } from "./filter"
import { fuse, type Localization } from "./localize"
import { frameType, parseCsiLine, type CsiFrame } from "./parse"
import { PresenceDetector } from "./presence"
import { LINK_LENGTH, LINKS, type Link } from "./zone"

// Silnik CSI: jeden na proces serwera. Czyta port odbiornika, rozdziela ramki na łącza (jeden nadajnik = jedno łącze,
// lib/csi/zone.ts), dla każdego łącza prowadzi detektor ruchu i detektor obecności, łączy ich wyniki
// (ruch/obecność: którekolwiek łącze; pozycja: iloczyn rozkładów) i co TICK_MS rozsyła paczkę do przeglądarek.
// Łącze bez świeżych ramek (np. wyłączony nadajnik) jest pomijane w kalibracji i w wyniku łącznym.
// Czarna skrzynka: ostatnie JOURNAL_MS (10 min) surowych linii CSI i zdarzeń (kalibracja, punkty, zmiany stanu)
// można zrzucić do data/dumps (POST /api/dump), żeby odtworzyć problem w `pnpm eval` lub analizie.
// Uwaga: singleton przeżywa przeładowania w `next dev`, więc zmiany w lib/csi wymagają restartu serwera.

const PORT = process.env.CSI_PORT ?? "/dev/ttyUSB0"
const BAUD = Number(process.env.CSI_BAUD ?? 921600)

const TICK_MS = 100
const RECONNECT_MS = 2000
/** 15 s: kanał mikroruchu obecności potrzebuje kilku pełnych okien 6 s. */
const CALIBRATION_MS = 15_000
/** Czas na odejście ze strefy po kliknięciu „Kalibruj” (także od laptopa przy odbiorniku). */
const CALIBRATION_DELAY_MS = 5000
/**
 * Skok cechy ruchu w kalibracji (maksimum / mediana) ponad tyle = ktoś przeszedł przez strefę.
 * Spokojne okna w hali: 1,8–2,0; okna z częściowym ruchem do 7,3 (zrzuty 2026-12-01). Próg tylko dla wyraźnych przypadków.
 */
const CALIBRATION_BURST_LIMIT = 3.5
/** Łącze jest aktywne, gdy ostatnia ramka przyszła najwyżej tyle temu. */
const ACTIVE_MS = 2000
/** Przerwa w ramkach łącza, po której jego kalibracja może być nieaktualna (np. przestawione płytki). */
const STALE_GAP_MS = 10_000
const JOURNAL_MS = 10 * 60_000
const DUMP_DIR =
  process.env.CSI_DUMP_DIR ?? path.resolve(process.cwd(), "..", "data", "dumps")

export type EngineStatus = {
  port: string
  connected: boolean
  error: string | null
  /** MAC-i nadajników aktywnych łączy */
  txMacs: string[]
  calibrating: boolean
  calibrated: boolean
  /** odliczanie kalibracji: najpierw czas na odejście, potem pomiar */
  calibration: { phase: "leave" | "measure"; remainingS: number } | null
  /** ostrzeżenie dla użytkownika (zła lub nieaktualna kalibracja) */
  warning: string | null
}

export type LinkTick = {
  name: string
  mac: string
  active: boolean
  calibrated: boolean
  rate: number
  retryRate: number
  rssi: number | null
  /** detektor głównego kafla (ESPectre albo nasz, gdy ESPectre niedostępny) */
  motion: { score: number | null; alarm: boolean; algorithm: string }
  presence: {
    score: number | null
    present: boolean
    channels: {
      shape: number | null
      rssi: number | null
      micro: number | null
      anchor: number | null
      /** wzrost trybu transmisji (MCS) nadajnika ponad kalibrację */
      rate: number | null
    }
  }
}

export type AlgorithmTick = {
  info: AlgorithmInfo
  /** wynik łączny: maksimum po łączach z ramkami i kalibracją algorytmu; stan z któregokolwiek łącza */
  score: number | null
  active: boolean
  links: { score: number | null; active: boolean; calibrated: boolean }[]
}

export type Tick = {
  status: EngineStatus
  stats: {
    /** ramki/s od wszystkich nadajników łącznie */
    rate: number
    foreignRate: number
    foreignTotal: number
    /** linie CSI odrzucone przez walidację (uszkodzone na porcie szeregowym) na sekundę i łącznie */
    rejectedRate: number
    rejectedTotal: number
    /** ponowienia ramek nadajników na sekundę (pomijane) */
    retryRate: number
    /** ramki/s według typu (HT40, legacy20, ...) */
    types: Record<string, number>
    rssi: number | null
    noiseFloor: number | null
    channel: number | null
  }
  links: LinkTick[]
  /** wszystkie algorytmy (nasze i porównawcze) uruchomione równolegle na tych samych ramkach */
  algorithms: AlgorithmTick[]
  /** wynik łączny: maksimum po łączach, alarm z któregokolwiek łącza */
  motion: { score: number | null; alarm: boolean }
  presence: {
    score: number | null
    present: boolean
    /**
     * Rozkład pozycji (iloczyn rozkładów łączy), liczony cały czas po kalibracji (gdy strefa pusta: podgląd modelu).
     * x, y: najbardziej prawdopodobna komórka we współrzędnych mapy 0..1 (lib/csi/zone.ts);
     * heatmap: GRID × GRID prawdopodobieństw przeskalowanych do maksimum 1 (wiersz = y).
     */
    estimate: {
      x: number
      y: number
      confidence: number
      heatmap: number[]
    } | null
    /** błąd łącznego przewidywania kolejnych punktów przed ich nauczeniem (w długościach łącza 1) */
    curve: number[]
    anchors: { id: number; x: number; y: number }[]
    learning: {
      x: number
      y: number
      phase: "go" | "hold"
      remainingS: number
    } | null
  }
  /** znormalizowane amplitudy ramek łącza 1 (wodospad, profil) odebranych od ostatniego ticku */
  frames: number[][]
  /** wynik łączny ruchu i obecności, próbkowany przy ramkach pierwszego aktywnego łącza */
  scores: number[]
  presenceScores: number[]
  baseline: number[] | null
}

type Listener = (tick: Tick) => void

class LinkState {
  readonly filter: FrameFilter
  motion = new MotionDetector({ calibrationMs: CALIBRATION_MS })
  presence: PresenceDetector
  /** nasze detektory (te same obiekty co wyżej) i algorytmy porównawcze */
  algorithms: Algorithm[]
  ownTimes: number[] = []
  retryTimes: number[] = []
  types: { t: number; type: string }[] = []
  last: CsiFrame | null = null
  lastFrameAt = 0
  stale = false
  /** ostatni odcisk tego łącza już uwzględniony w łącznej krzywej uczenia */
  seenLearned: unknown = null

  constructor(readonly link: Link) {
    // Wszystkie typy ramek nadajnika: detektory same rozdzielają profile typów.
    this.filter = new FrameFilter(link.mac, true)
    this.presence = new PresenceDetector({ link })
    this.algorithms = comparisonFor(this.motion, this.presence)
  }

  active(now: number) {
    return now - this.lastFrameAt < ACTIVE_MS
  }

  get calibrating() {
    return this.motion.calibrating || this.presence.calibrating
  }

  get calibrated() {
    return this.motion.calibrated && this.presence.calibrated
  }
}

class CsiEngine {
  private port: SerialPort | null = null
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private listeners = new Set<Listener>()
  private status = { connected: false, error: null as string | null }

  private links = LINKS.map((link) => new LinkState(link))
  private last: CsiFrame | null = null
  private pendingFrames: number[][] = []
  private pendingScores: number[] = []
  private pendingPresence: number[] = []
  private foreignTimes: number[] = []
  private foreignTotal = 0
  private rejectedTimes: number[] = []
  private rejectedTotal = 0
  private journal: { t: number; text: string }[] = []
  private wasPresent = false
  private wasAlarm = false
  private calibrationStartsAt: number | null = null
  private wasCalibrating = false
  private calibrationUntil = 0
  private stale: string | null = null
  private lastEsp: number | null = null
  /** łączna krzywa uczenia i zbierane przewidywania łączy dla trwającej nauki punktu */
  private curve: number[] = []
  private pendingLearn: {
    x: number
    y: number
    befores: Localization[]
  } | null = null

  constructor() {
    this.connect()
    setInterval(() => this.flush(), TICK_MS)
  }

  subscribe(fn: Listener) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  /**
   * Kalibracja pustej strefy (próg ruchu i profil odniesienia obecności) tylko na żądanie: po CALIBRATION_DELAY_MS
   * na odejście. Kalibracja automatyczna przy starcie wypadała przy przestawianiu płytek i dawała złe progi
   * (zrzut 2026-12-01: obecność ani razu nie włączyła się mimo ruchu w strefie).
   */
  calibrate(): string | null {
    const now = Date.now()
    if (!this.links.some((l) => l.active(now)))
      return "Brak ramek od nadajników: kalibracja nie ma z czego liczyć."
    if (this.calibrationStatus(now)) return "Kalibracja już trwa."
    if (this.learningStatus(now))
      return "Trwa uczenie punktu: poczekaj, aż się skończy."
    this.log("calibration_requested")
    this.calibrationStartsAt = now + CALIBRATION_DELAY_MS
    return null
  }

  private startCalibration(now: number) {
    const active = this.links.filter((l) => l.active(now))
    this.log("calibration", {
      ms: CALIBRATION_MS,
      links: active.map((l) => l.link.mac),
    })
    this.calibrationStartsAt = null
    this.calibrationUntil = now + CALIBRATION_MS
    this.stale = null
    for (const l of active) {
      l.stale = false
      l.motion.calibrate(now, CALIBRATION_MS)
      l.presence.calibrate(now, CALIBRATION_MS)
      for (const a of l.algorithms) a.calibrate(now, CALIBRATION_MS)
    }
  }

  /** Uczy odcisk punktu mapy (x, y w 0..1) na wszystkich aktywnych łączach: czas na dojście, potem pomiar w bezruchu. */
  learnAnchor(x: number, y: number): string | null {
    const now = Date.now()
    if (this.calibrationStatus(now))
      return "Trwa kalibracja: punkt można nauczyć po jej zakończeniu."
    const ready = this.links.filter((l) => l.active(now) && l.calibrated)
    if (!ready.length) return "Brak skalibrowanego łącza z ramkami."
    this.log("learn", { x, y })
    this.pendingLearn = { x, y, befores: [] }
    for (const l of ready) l.presence.learn(now, x, y)
    return null
  }

  clearAnchors() {
    this.log("clear_anchors")
    this.curve = []
    this.pendingLearn = null
    for (const l of this.links) {
      l.presence.clearAnchors()
      l.seenLearned = null
    }
  }

  /** Zapisuje czarną skrzynkę do pliku; zwraca ścieżkę względem katalogu repozytorium. */
  dump() {
    mkdirSync(DUMP_DIR, { recursive: true })
    const file = path.join(
      DUMP_DIR,
      `${new Date().toISOString().replace(/[:.]/g, "-")}.log`
    )
    writeFileSync(file, this.journal.map((e) => e.text).join("\n") + "\n")
    return path.relative(path.resolve(process.cwd(), ".."), file)
  }

  /** Zdarzenie w czarnej skrzynce; `esp` pozwala dopasować je do znaczników czasu ramek CSI. */
  private log(event: string, data: Record<string, unknown> = {}) {
    const t = Date.now()
    const esp = this.last?.localTimestamp ?? null
    this.journal.push({
      t,
      text: `#EVENT ${JSON.stringify({ t, esp, event, ...data })}`,
    })
  }

  private connect() {
    const port = new SerialPort({ path: PORT, baudRate: BAUD, autoOpen: false })
    this.port = port
    const parser = port.pipe(new ReadlineParser({ delimiter: "\n" }))
    // Zdarzenia ze starego, porzuconego portu są ignorowane.
    parser.on(
      "data",
      (line: string) => this.port === port && this.onLine(line.trim())
    )
    port.on("close", () => this.port === port && this.retry("port zamknięty"))
    port.on("error", (err) => this.port === port && this.retry(err.message))
    port.open((err) => {
      if (this.port !== port) return
      if (err) return this.retry(err.message)
      // Nie resetujemy płytki przez RTS/DTR: serialport przestawia te linie po kolei
      // i wpychało to ESP32 w tryb wgrywania (2026-12-01).
      this.status.connected = true
      this.status.error = null
    })
  }

  // Dock USB potrafi zgubić płytkę, więc po błędzie próbujemy ponownie zamiast się poddać.
  private retry(reason: string) {
    this.status.connected = false
    this.status.error = reason
    if (this.reconnectTimer) return
    const old = this.port
    this.port = null
    if (old?.isOpen) old.close(() => {})
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, RECONNECT_MS)
  }

  private onLine(line: string) {
    const now = Date.now()
    if (!line) return
    const frame = parseCsiLine(line)
    if (!frame) {
      // Linia CSI, która nie przeszła walidacji (uszkodzona/sklejona), albo komunikat odbiornika
      // (np. logi startowe po restarcie). Oba trafiają do czarnej skrzynki do analizy jakości łącza.
      const csi = line.includes("CSI_DATA")
      if (csi) {
        this.rejectedTimes.push(now)
        this.rejectedTotal++
      }
      this.journal.push({ t: now, text: `${csi ? "#REJECT" : "#LOG"} ${line}` })
      return
    }
    this.journal.push({ t: now, text: line })

    const l = this.links.find((x) => x.link.mac === frame.mac)
    if (!l) {
      this.foreignTimes.push(now)
      this.foreignTotal++
      return
    }
    const verdict = l.filter.classify(frame, now)
    if (verdict === "retry") l.retryTimes.push(now)
    if (verdict !== "accepted") return
    this.checkReceiverRestart(frame.localTimestamp)
    l.lastFrameAt = now
    l.ownTimes.push(now)
    l.types.push({ t: now, type: frameType(frame) })
    l.last = frame
    this.last = frame

    const norm = l.motion.push(frame, now)
    l.presence.push(frame, now)
    for (const a of l.algorithms) a.push(frame, now)
    this.collectLearned(l)
    if (l === this.links[0]) this.pendingFrames.push(Array.from(norm, round3))
    // Wykresy próbkujemy przy ramkach pierwszego aktywnego łącza, żeby historia miała stałe 50 próbek/s.
    if (l === this.links.find((x) => x.active(now))) {
      this.pendingScores.push(
        round3(this.motionScore(now) ?? l.motion.channels.amp.value)
      )
      this.pendingPresence.push(round3(this.presenceScore(now) ?? 0))
    }
    const alarm = this.alarm(now)
    const present = this.present(now)
    if (present !== this.wasPresent) {
      this.wasPresent = present
      this.log(present ? "presence_on" : "presence_off", {
        links: this.links.map((x) => x.presence.channels),
      })
    }
    if (alarm !== this.wasAlarm) {
      this.wasAlarm = alarm
      this.log(alarm ? "motion_on" : "motion_off")
    }
  }

  /** Łącza, które biorą udział w wyniku łącznym: skalibrowane i z ramkami. */
  private live(now: number) {
    return this.links.filter((l) => l.calibrated && l.active(now))
  }

  /**
   * Detektor ruchu głównego kafla dla łącza: ESPectre (dostrojony do nas), gdy działa i jest skalibrowany,
   * inaczej nasz (np. brak lokalnej kopii ESPectre albo kalibracja jeszcze trwa).
   */
  private mainMotion(l: LinkState): { score: number | null; alarm: boolean; name: string } {
    const esp = l.algorithms.find((a) => a.info.id === "espectre-mvs")
    if (esp?.calibrated && !esp.calibrating)
      return { score: esp.score, alarm: esp.active, name: esp.info.name }
    return { score: l.motion.score, alarm: l.motion.alarm, name: "nasz" }
  }

  private motionScore(now: number) {
    const s = this.live(now).map((l) => this.mainMotion(l).score ?? 0)
    return s.length ? Math.max(...s) : null
  }

  private presenceScore(now: number) {
    const s = this.live(now).map((l) => l.presence.score ?? 0)
    return s.length ? Math.max(...s) : null
  }

  private alarm(now: number) {
    return this.live(now).some((l) => this.mainMotion(l).alarm)
  }

  private present(now: number) {
    return this.live(now).some((l) => l.presence.present)
  }

  private learningStatus(now: number) {
    for (const l of this.links) {
      const s = l.presence.learningStatus(now)
      if (s) return s
    }
    return null
  }

  /**
   * Łączna krzywa uczenia: każde łącze zapisuje swoje przewidywanie tuż przed nauczeniem punktu,
   * a gdy wszystkie łącza skończą naukę, liczymy błąd przewidywania łącznego (iloczyn rozkładów).
   */
  private collectLearned(l: LinkState) {
    const learned = l.presence.lastLearned
    if (!learned || learned === l.seenLearned) return
    l.seenLearned = learned
    this.pendingLearn?.befores.push(learned.before)
  }

  private finishLearning(now: number) {
    const p = this.pendingLearn
    if (!p || this.learningStatus(now)) return
    this.pendingLearn = null
    const joint = fuse(p.befores)
    if (!joint) return
    const error = Math.hypot(joint.x - p.x, joint.y - p.y) / LINK_LENGTH
    this.curve.push(error)
    this.log("learned", { x: p.x, y: p.y, error, links: p.befores.length })
  }

  /** Zegar odbiornika (µs od startu) cofnięty = odbiornik się zrestartował; przekręcenie licznika 2^32 to nie restart. */
  private checkReceiverRestart(esp: number) {
    const prev = this.lastEsp
    this.lastEsp = esp
    if (prev === null || esp + 1_000_000 > prev) return
    if (prev > 2 ** 32 - 10_000_000 && esp < 10_000_000) return
    this.log("receiver_restart")
    if (this.links.some((l) => l.calibrated))
      this.stale = "Odbiornik się zrestartował"
  }

  private calibrationStatus(now: number): EngineStatus["calibration"] {
    if (this.calibrationStartsAt !== null) {
      return {
        phase: "leave",
        remainingS: Math.ceil((this.calibrationStartsAt - now) / 1000),
      }
    }
    if (this.links.some((l) => l.calibrating) && this.calibrationUntil) {
      return {
        phase: "measure",
        remainingS: Math.max(
          0,
          Math.ceil((this.calibrationUntil - now) / 1000)
        ),
      }
    }
    return null
  }

  private warning(now: number): string | null {
    if (this.stale)
      return `${this.stale}: kalibracja może być nieaktualna. Skalibruj pustą strefę ponownie.`
    const staleLink = this.links.find((l) => l.stale)
    if (staleLink)
      return `Przerwa w danych od: ${staleLink.link.name}. Jeśli płytka była przestawiana, skalibruj ponownie.`
    const failed = this.links.find((l) => l.presence.calibrationFailed)
    if (failed)
      return `Kalibracja obecności (${failed.link.name}) nie powiodła się (${failed.presence.calibrationFailed}). Skalibruj ponownie.`
    const burst = this.links.find(
      (l) =>
        !l.motion.calibrating &&
        (l.motion.calibrationBurst ?? 0) > CALIBRATION_BURST_LIMIT
    )
    if (burst)
      return `Podczas kalibracji ktoś chyba przeszedł przez strefę (${burst.link.name}: skok ruchu ${burst.motion.calibrationBurst!.toFixed(1)}× ponad typowy poziom kalibracji). Powtórz kalibrację, gdy nikogo nie ma w strefie.`
    const missing = this.links.find(
      (l) => l.active(now) && !l.calibrated && !l.calibrating
    )
    if (missing && this.links.some((l) => l.calibrated))
      return `${missing.link.name} nadaje, ale nie był skalibrowany (włączony po kalibracji). Skalibruj ponownie, żeby dołączyć to łącze.`
    return null
  }

  /**
   * Wyniki każdego algorytmu na każdym łączu i łącznie (łącza z ramkami, na których algorytm jest skalibrowany),
   * a dla rodzaju z co najmniej dwoma algorytmami także głosowanie: „którykolwiek” i „co najmniej 2”.
   */
  private algorithmTicks(now: number): AlgorithmTick[] {
    const ticks = this.singleAlgorithmTicks(now)
    const out: AlgorithmTick[] = []
    for (const kind of ["motion", "presence"] as const) {
      const group = ticks.filter((t) => t.info.kind === kind)
      out.push(...group)
      if (group.length < 2) continue
      // większość: ponad połowa algorytmów danego rodzaju
      const majority = Math.floor(group.length / 2) + 1
      for (const k of [...new Set([1, 2, majority])].sort((a, b) => a - b))
        out.push(vote(group, k, kind, k === majority))
    }
    return out
  }

  private singleAlgorithmTicks(now: number): AlgorithmTick[] {
    const first = this.links[0]
    return first.algorithms.map((a, i) => {
      const per = this.links.map((l) => l.algorithms[i])
      const live = per.filter(
        (x, j) => x.calibrated && this.links[j].active(now)
      )
      const scores = live.map((x) => x.score ?? 0)
      return {
        info: a.info,
        score: scores.length ? round3(Math.max(...scores)) : null,
        active: live.some((x) => x.active),
        links: per.map((x) => ({
          score: roundOrNull(x.score),
          active: x.active,
          calibrated: x.calibrated,
        })),
      }
    })
  }

  private flush() {
    const now = Date.now()
    if (this.calibrationStartsAt !== null && now >= this.calibrationStartsAt)
      this.startCalibration(now)
    // Detektory kończą kalibrację dopiero przy ramce po jej czasie; bez ramek UI wisiałby na „Kalibruję… 0”.
    if (
      this.calibrationUntil &&
      now > this.calibrationUntil + 3000 &&
      this.links.some((l) => l.calibrating)
    ) {
      this.calibrationUntil = 0
      this.log("calibration_timeout")
      this.stale = "Kalibracja nie dostała danych od nadajnika"
    }
    for (const l of this.links) {
      if (
        !l.stale &&
        l.calibrated &&
        l.lastFrameAt &&
        now - l.lastFrameAt > STALE_GAP_MS
      ) {
        this.log("data_gap", { link: l.link.mac })
        l.stale = true
      }
    }
    this.finishLearning(now)
    while (this.journal.length && this.journal[0].t < now - JOURNAL_MS)
      this.journal.shift()
    const cutoff = now - 1000
    this.foreignTimes = this.foreignTimes.filter((t) => t > cutoff)
    this.rejectedTimes = this.rejectedTimes.filter((t) => t > cutoff)
    const types: Record<string, number> = {}
    for (const l of this.links) {
      l.ownTimes = l.ownTimes.filter((t) => t > cutoff)
      l.retryTimes = l.retryTimes.filter((t) => t > cutoff)
      l.types = l.types.filter((f) => f.t > cutoff)
      for (const f of l.types) types[f.type] = (types[f.type] ?? 0) + 1
    }

    const calibrating = this.links.some((l) => l.calibrating)
    if (this.wasCalibrating && !calibrating) {
      this.log("calibration_done", {
        links: this.links.map((l) => ({
          mac: l.link.mac,
          calibrated: l.calibrated,
          burst: l.motion.calibrationBurst,
          slowRatio: l.presence.calibrationMotion,
        })),
      })
    }
    this.wasCalibrating = calibrating
    const learning = this.learningStatus(now)
    const live = this.live(now)
    const active = this.links.filter((l) => l.active(now))
    const first = this.links[0]
    const tick: Tick = {
      status: {
        port: PORT,
        ...this.status,
        txMacs: active.map((l) => l.link.mac),
        calibrating: this.calibrationStatus(now) !== null,
        calibrated: active.length > 0 && active.every((l) => l.calibrated),
        calibration: this.calibrationStatus(now),
        warning: this.warning(now),
      },
      stats: {
        rate: this.links.reduce((s, l) => s + l.ownTimes.length, 0),
        foreignRate: this.foreignTimes.length,
        foreignTotal: this.foreignTotal,
        rejectedRate: this.rejectedTimes.length,
        rejectedTotal: this.rejectedTotal,
        retryRate: this.links.reduce((s, l) => s + l.retryTimes.length, 0),
        types,
        rssi: this.last?.rssi ?? null,
        noiseFloor: this.last?.noiseFloor ?? null,
        channel: this.last?.channel ?? null,
      },
      links: this.links.map((l) => ({
        name: l.link.name,
        mac: l.link.mac,
        active: l.active(now),
        calibrated: l.calibrated,
        rate: l.ownTimes.length,
        retryRate: l.retryTimes.length,
        rssi: l.last?.rssi ?? null,
        motion: {
          score: roundOrNull(this.mainMotion(l).score),
          alarm: this.mainMotion(l).alarm,
          algorithm: this.mainMotion(l).name,
        },
        presence: {
          score: roundOrNull(l.presence.score),
          present: l.presence.present,
          channels: {
            shape: roundOrNull(l.presence.channels.shape),
            rssi: roundOrNull(l.presence.channels.rssi),
            micro: roundOrNull(l.presence.channels.micro),
            anchor: roundOrNull(l.presence.channels.anchor),
            rate: roundOrNull(l.presence.channels.rate),
          },
        },
      })),
      algorithms: this.algorithmTicks(now),
      motion: {
        score: roundOrNull(this.motionScore(now)),
        alarm: this.alarm(now),
      },
      presence: {
        score: roundOrNull(this.presenceScore(now)),
        present: this.present(now),
        estimate: toEstimate(
          fuse(live.flatMap((l) => l.presence.estimate() ?? []))
        ),
        curve: this.curve.map(round3),
        anchors: (live[0] ?? first).presence.anchorList(),
        learning: learning && {
          x: learning.x,
          y: learning.y,
          phase: learning.phase,
          remainingS: Math.ceil(learning.remainingMs / 1000),
        },
      },
      frames: this.pendingFrames,
      scores: this.pendingScores,
      presenceScores: this.pendingPresence,
      baseline: first.motion.baseline
        ? Array.from(first.motion.baseline, round3)
        : null,
    }
    this.pendingFrames = []
    this.pendingScores = []
    this.pendingPresence = []
    for (const fn of this.listeners) fn(tick)
  }
}

/** Głosowanie: wynik = k-ty największy wynik w grupie (wyniki są względem progów), stan = co najmniej k algorytmów. */
function vote(
  group: AlgorithmTick[],
  k: number,
  kind: AlgorithmInfo["kind"],
  majority = false
): AlgorithmTick {
  const kth = (scores: (number | null)[]) => {
    const s = scores.filter((x): x is number => x !== null).sort((a, b) => b - a)
    return s.length >= k ? round3(s[k - 1]) : null
  }
  const what = kind === "motion" ? "ruchu" : "obecności"
  return {
    info: {
      id: majority ? `vote-${kind}-majority` : `vote-${kind}-${k}`,
      name: majority
        ? `Głos większości: ${k} z ${group.length}`
        : k === 1
          ? "Głosowanie: którykolwiek"
          : `Głosowanie: co najmniej ${k}`,
      kind,
      source: "własny (lib/csi/engine.ts)",
      license: "MIT",
      summary:
        k === 1
          ? `Alarm, gdy dowolny z algorytmów ${what} przekroczy swój próg`
          : `Alarm, gdy co najmniej ${k} algorytmy ${what} jednocześnie przekroczą swoje progi`,
    },
    score: kth(group.map((g) => g.score)),
    active: group.filter((g) => g.active).length >= k,
    links: group[0].links.map((_, j) => ({
      score: kth(group.map((g) => (g.links[j].calibrated ? g.links[j].score : null))),
      active: group.filter((g) => g.links[j].active).length >= k,
      calibrated: group.some((g) => g.links[j].calibrated),
    })),
  }
}

function toEstimate(e: Localization | null): Tick["presence"]["estimate"] {
  if (!e) return null
  const max = Math.max(...e.probs)
  return {
    x: e.x,
    y: e.y,
    confidence: round3(e.confidence),
    heatmap: Array.from(e.probs, (v) => Math.round((100 * v) / max) / 100),
  }
}

function round3(x: number) {
  return Math.round(x * 1000) / 1000
}

function roundOrNull(x: number | null) {
  return x === null ? null : round3(x)
}

const globalForCsi = globalThis as unknown as { csiEngine?: CsiEngine }
export const csiEngine = (globalForCsi.csiEngine ??= new CsiEngine())
