import { LINK_LENGTH } from "@/lib/csi/zone"

// Układ przejazdu kolejowego w metrach: oś X wzdłuż toru, oś Z wzdłuż drogi, Y w górę, środek przejazdu w (0, 0).
// Półrogatki stoją po skosie, każda po prawej stronie jezdni przed torem (ruch prawostronny), a płytki ESP32 wiszą
// na ich słupkach. Łącze nadajnik → odbiornik przecina więc przejazd po przekątnej, nad torem i obiema jezdniami.
// Wymiary to typowy przejazd jednotorowy z drogą dwupasową, a nie pomiar konkretnego miejsca. Mapa strefy
// (lib/csi/zone.ts) jest bez jednostek, więc scena tylko skaluje ją tak, żeby łącze na mapie pokryło się z tym
// między słupkami (MAP_M).

/** pół szerokości jezdni (dwa pasy po 3 m) */
export const ROAD_HALF = 3
/** słupek półrogatki stoi tyle za krawędzią jezdni */
export const POST_SHOULDER = 0.6
/** odległość półrogatki od osi toru */
export const BARRIER_Z = 4
/** rozstaw szyn (tor normalny) */
export const GAUGE = 1.435
/** wysokość osi ramienia rogatki i płytki na słupku (płytka nad ramieniem, na wysokości tułowia) */
export const ARM_Y = 0.95
export const BOARD_Y = 1.3
/** płytka wisi tyle od osi słupka, po stronie przejazdu */
const BOARD_OFFSET = 0.16

const POST_X = ROAD_HALF + POST_SHOULDER

/**
 * Słupki półrogatek: przy nadajniku zamyka prawy pas dla jadących w stronę −Z (ramię idzie w stronę −X), przy
 * odbiorniku prawy pas dla jadących w stronę +Z (ramię w stronę +X). Sygnalizatory patrzą na nadjeżdżających.
 */
export const POSTS = [
  { x: POST_X, z: BARRIER_Z, arm: -1, face: 1 },
  { x: -POST_X, z: -BARRIER_Z, arm: 1, face: -1 },
] as const

const [TX_POST, RX_POST] = POSTS
const span = Math.hypot(RX_POST.x - TX_POST.x, RX_POST.z - TX_POST.z)
const toward = (
  from: { x: number; z: number },
  to: { x: number; z: number }
) => ({
  x: from.x + ((to.x - from.x) / span) * BOARD_OFFSET,
  z: from.z + ((to.z - from.z) / span) * BOARD_OFFSET,
})

/** położenie płytek (na podłodze; wysokość BOARD_Y) */
export const TX_BOARD = toward(TX_POST, RX_POST)
export const RX_BOARD = toward(RX_POST, TX_POST)

/** długość łącza w metrach (do strefy Fresnela) */
export const LINK_M = Math.hypot(
  RX_BOARD.x - TX_BOARD.x,
  RX_BOARD.z - TX_BOARD.z
)

/** metry na jednostkę mapy strefy: łącze ma na mapie długość LINK_LENGTH */
export const MAP_M = LINK_M / LINK_LENGTH
