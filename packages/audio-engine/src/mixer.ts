// Shared by real-time playback, offline bounces and the Worker's project validator.
export const effects = ['Dry', 'Underwater', 'Phone', 'Cassette', 'Stutter', 'Echo'] as const
export type Channel = { gain?: number; pan?: number; send?: number; effect?: number; name?: string; color?: string; feel?:boolean }
export type Mix = Record<string, Channel>
export const trackColors = ['#ff589d', '#42dafa', '#ffac41', '#a1ed48', '#FFC9A8', '#ffec59']

export function cleanMix(value: unknown): Mix {
  const result: Mix = {}
  if (!value || typeof value !== 'object') return result
  for (const id of ['main', 'pads', 'drums', '1', '2', '3', '4', '5']) {
    const v = (value as Mix)[id]
    if (!v || typeof v !== 'object') continue
    const c: Channel = {}
    for (const prop of ['gain','pan','send','effect'] as const) {
      const n = v[prop]
      if (typeof n !== 'number' || !Number.isInteger(n)) continue
      if (prop === 'gain' && n >= 0 && n <= 150 && n !== 100) c.gain = n
      if (prop === 'pan' && n >= -100 && n <= 100 && n) c.pan = n
      if (prop === 'send' && n > 0 && n <= 100) c.send = n
      if (prop === 'effect' && n > 0 && n < effects.length) c.effect = n
    }
    if (typeof v.name === 'string' && v.name.trim()) c.name = v.name.trim().slice(0,24)
    if (typeof v.color === 'string' && trackColors.includes(v.color)) c.color = v.color
    if (v.feel === true) c.feel = true
    if (Object.keys(c).length) result[id] = c
  }
  return result
}

// Each channel has an insert and a post-fader echo send. Reuse the nodes
// between hits. Changing a fader never interrupts a playing voice.
export function createMixer(ctx: BaseAudioContext, keys: AudioNode, master: GainNode, live: boolean) {
  let data: Mix = {}, solo = '', tempo = 100
  function set(param: AudioParam, value: number) {
    if (live) param.setTargetAtTime(value, ctx.currentTime, 0.009)
    else param.value = value
  }
  function meter(node: AudioNode) {
    if (!live) return () => 0
    const a = ctx.createAnalyser()
    a.fftSize = 2048
    node.connect(a)
    const samples = new Float32Array(a.fftSize)
    return () => {
      a.getFloatTimeDomainData(samples)
      let peak = 0
      for (const x of samples) peak = Math.max(peak, Math.abs(x))
      return peak
    }
  }
  const masterLevel = meter(master)
  function strip(id: string) {
    const input = ctx.createGain(), level = ctx.createGain(), pan = ctx.createStereoPanner()
    const target = id === 'drums' ? master : id === 'pads' ? keys : channel('pads')
    level.connect(pan).connect(target)
    const read = meter(pan)
    const echo = ctx.createDelay(2), wet = ctx.createGain(), fb = ctx.createGain()
    wet.gain.value = 0
    fb.gain.value = .32
    pan.connect(wet).connect(echo).connect(target)
    echo.connect(fb).connect(echo)
    let current = -1, lastTempo = 0, dispose = () => {}
    function insert(mode: number) {
      if (mode === current && (mode !== 4 || tempo === lastTempo)) return
      lastTempo = tempo
      current = mode
      dispose()
      input.disconnect()
      const nodes: AudioNode[] = []
      let lfo: OscillatorNode | undefined
      dispose = () => { lfo?.stop(); nodes.forEach(n => n.disconnect()) }
      const filter = (type: BiquadFilterType, hz: number) => {
        const node = ctx.createBiquadFilter()
        node.type = type
        node.frequency.value = hz
        node.Q.value = .65
        nodes.push(node)
        return node
      }
      if (mode === 1) input.connect(filter('lowpass',620)).connect(level)
      else if (mode === 2) input.connect(filter('highpass',500)).connect(filter('lowpass',2850)).connect(level)
      else if (mode === 3) {
        const delay = ctx.createDelay(.025), depth = ctx.createGain()
        delay.delayTime.value = .009
        lfo = ctx.createOscillator()
        lfo.frequency.value = 1.6
        depth.gain.value = .00085
        lfo.connect(depth).connect(delay.delayTime)
        lfo.start()
        input.connect(filter('lowpass',5700)).connect(delay).connect(level)
        nodes.push(delay,depth,lfo)
      } else {
        input.connect(level)
        if (mode === 4) {
          // Retrigger the audio in three fading sixteenth-note taps.
          for (let k = 1; k <= 3; k++) {
            const delay = ctx.createDelay(2), tap = ctx.createGain()
            delay.delayTime.value = k * 15 / tempo
            tap.gain.value = .78 ** k
            input.connect(delay).connect(tap).connect(level)
            nodes.push(delay,tap)
          }
        }
      }
    }
    function update() {
      const c = data[id] || {}
      insert(c.effect || 0)
      set(level.gain, solo && id !== solo && id !== 'pads' ? 0 : (c.gain ?? 100) / 100)
      set(pan.pan, (c.pan ?? 0) / 100)
      set(echo.delayTime, 45 / tempo)
      set(wet.gain, (c.effect === 5 ? .46 : 0) + (c.send || 0) / 135)
    }
    update()
    return { input, read, update }
  }
  const strips = new Map<string, ReturnType<typeof strip>>()
  function channel(id: string): GainNode {
    if (!strips.has(id)) strips.set(id, strip(id))
    return strips.get(id)!.input
  }
  return {
    channel,
    update(mix: Mix, bpm: number, isolate = '') {
      data = mix
      tempo = Math.min(240, Math.max(40, bpm || 100))
      solo = isolate
      set(master.gain, .92 * (data.main?.gain ?? 100) / 100)
      strips.forEach(channel => channel.update())
    },
    peak(id: string) { return id === 'main' ? masterLevel() : strips.get(id)?.read() || 0 }
  }
}
