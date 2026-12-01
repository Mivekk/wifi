/** Krótki sygnał dźwiękowy (AudioContext musi powstać w obsłudze kliknięcia, przez politykę autoodtwarzania). */
export function beep(ctx: AudioContext, frequency: number) {
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.frequency.value = frequency
  gain.gain.setValueAtTime(0.15, ctx.currentTime)
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25)
  osc.connect(gain).connect(ctx.destination)
  osc.start()
  osc.stop(ctx.currentTime + 0.25)
}
