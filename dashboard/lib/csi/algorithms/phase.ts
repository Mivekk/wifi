import { principalEnergy } from "../detector"
import { frameType, SUBCARRIER_COUNT, type CsiFrame } from "../parse"
import { FeatureAlgorithm, type AlgorithmInfo } from "./types"

// Ruch z oczyszczonej fazy (CsiFrame.phase: bez nachylenia i offsetu). Ten sam potok co nasz detektor amplitudy,
// żeby różnica wyników wynikała z cechy: odchyłka od średniej typu ramki, bloki po 5 ramek, energia 2 składowych
// głównych w oknie 20 bloków (2 s), próg mediana + 8·MAD z kalibracji, ta sama histereza.

export const PHASE_MOTION: AlgorithmInfo = {
  id: "phase-pca",
  name: "Faza oczyszczona (PCA)",
  kind: "motion",
  source:
    "liniowa sanityzacja fazy (Qian i in., PADS: Passive Detection of Moving Targets with Dynamic Speed using PHY Layer Information, ICPADS 2014); osobny offset połówek pasma: własny pomiar",
  license: "publikacja (bez kodu)",
  summary:
    "Energia 2 składowych głównych fazy po usunięciu nachylenia i offsetu, w oknie 2 s",
}

/** średnia typu ramki z ostatnich ~tylu ramek, jak `typeMeanFrames` w detektorze amplitudy */
const TYPE_MEAN_FRAMES = 500

export class PhasePca extends FeatureAlgorithm {
  readonly info = PHASE_MOTION
  private typeMeans = new Map<string, { profile: Float64Array; n: number }>()
  private blockSum = new Float64Array(SUBCARRIER_COUNT)
  private blockCount = 0
  private blocks: Float32Array[] = []
  private eigenvectors: Float64Array[] = []

  constructor(
    private readonly blockFrames = 5,
    private readonly windowBlocks = 20,
    private readonly components = 2
  ) {
    super(2, 40)
  }

  protected feature(frame: CsiFrame) {
    const dev = this.removeTypeMean(frame)
    for (let k = 0; k < SUBCARRIER_COUNT; k++) this.blockSum[k] += dev[k]
    if (++this.blockCount < this.blockFrames) return null

    this.blocks.push(
      Float32Array.from(this.blockSum, (s) => s / this.blockCount)
    )
    if (this.blocks.length > this.windowBlocks) this.blocks.shift()
    this.blockSum.fill(0)
    this.blockCount = 0
    if (this.blocks.length < this.windowBlocks) return null
    return principalEnergy(this.blocks, this.components, this.eigenvectors)
  }

  /** Odchyłka fazy od średniej typu ramki, zawinięta do (−π, π]; pierwsza ramka typu daje zera. */
  private removeTypeMean(frame: CsiFrame) {
    const type = frameType(frame)
    const mean = this.typeMeans.get(type)
    if (!mean) {
      this.typeMeans.set(type, {
        profile: Float64Array.from(frame.phase),
        n: 1,
      })
      return new Float64Array(SUBCARRIER_COUNT)
    }
    const dev = new Float64Array(SUBCARRIER_COUNT)
    mean.n = Math.min(mean.n + 1, TYPE_MEAN_FRAMES)
    for (let k = 0; k < SUBCARRIER_COUNT; k++) {
      const d = frame.phase[k] - mean.profile[k]
      dev[k] = Math.atan2(Math.sin(d), Math.cos(d))
      mean.profile[k] += dev[k] / mean.n
    }
    return dev
  }

  protected reset() {
    this.typeMeans.clear()
    this.blockSum.fill(0)
    this.blockCount = 0
    this.blocks = []
  }
}
