import type { Tick } from "@/lib/csi/engine"

// Stan widoku 3D liczony tak samo jak w klasycznym dashboardzie (components/dashboard/dashboard.tsx):
// brak ramek od nadajnika to „brak danych”, a nie „spokój”, a bez kalibracji detektory nic nie znaczą.

export type ViewState = {
  connected: boolean
  /** brak ramek od nadajnika, utracony odbiornik albo zerwany strumień */
  noData: boolean
  /** jest profil pustej strefy i nie trwa kalibracja */
  calibrated: boolean
  /** alarm detektora ruchu (cała linia nadajnik–odbiornik) */
  alarm: boolean
  /** detektor obecności (także nieruchoma osoba) */
  present: boolean
  /** wynik ruchu albo obecności jest teraz powyżej progu (1,00), bez podtrzymania detektorów i decyzji */
  aboveThreshold: boolean
}

export function viewState(tick: Tick | null, online: boolean): ViewState {
  const status = tick?.status
  const connected = online && !!status?.connected
  const noData = !connected || (!!status?.txMac && tick?.stats.rate === 0)
  const calibrated = !!status?.calibrated && !status.calibration
  const live = !noData && calibrated
  return {
    connected,
    noData,
    calibrated,
    alarm: live && !!tick?.motion.alarm,
    present: live && !!tick?.presence.present,
    aboveThreshold:
      live &&
      ((tick?.motion.score ?? 0) > 1 || (tick?.presence.score ?? 0) > 1),
  }
}

/**
 * Stan łącza nadajnik → odbiornik, czyli kolor linii w scenie; alert „ktoś między rogatkami” w HUD pokazuje się
 * dokładnie wtedy, gdy linia jest czerwona (`intrusion` = decyzja INTRUSION: ruch albo obecność ≥ 1 s przy alercie
 * pociągu). `detecting`: detektor już coś widzi, ale decyzja jeszcze czeka na potwierdzenie.
 * Gdy wynik spadnie poniżej progu, linia od razu wraca do `clear` i alert gaśnie: widok nie czeka na podtrzymanie
 * detektora ruchu (4 s) ani na ciszę decyzji (3 s). Decyzja serwera (i zmierzone na niej wyniki) się nie zmienia.
 */
export type LinkState = "off" | "disarmed" | "clear" | "detecting" | "intrusion"

export function linkState(tick: Tick | null, view: ViewState): LinkState {
  if (view.noData || !view.calibrated) return "off"
  const decision = tick?.decision.state
  if (decision === "DISARMED") return "disarmed"
  if (!view.aboveThreshold) return "clear"
  return decision === "INTRUSION" ? "intrusion" : "detecting"
}
