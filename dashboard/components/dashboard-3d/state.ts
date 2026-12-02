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
  }
}
