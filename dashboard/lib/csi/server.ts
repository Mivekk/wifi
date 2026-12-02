import { CsiEngine } from "./engine"

// Jeden silnik na proces serwera, tworzony przy pierwszym imporcie z trasy API. Osobny moduł, żeby skrypty
// (sesja syntetyczna, analiza) mogły importować engine.ts bez otwierania portu.
// Singleton przeżywa przeładowania w `next dev`, więc zmiany w lib/csi wymagają restartu serwera.
const globalForCsi = globalThis as unknown as { csiEngine?: CsiEngine }
export const csiEngine = (globalForCsi.csiEngine ??= new CsiEngine())
