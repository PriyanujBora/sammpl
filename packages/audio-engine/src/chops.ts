export type Mode = 'Even' | 'Drums' | 'Melody' | 'Voice'
type Candidate = { t: number; s: number; f: number[]; b: number; x: number }

// Find an attack near each division, retaining coverage of the phrase even
// when the analyser found very few onsets. The waveform handles stay ordered.
export function boundaries(start: number, end: number, count: number, mode: Mode, candidates: Candidate[]) {
  const step = (end - start) / count
  const cuts = [start]
  for (let k = 1; k < count; k++) {
    const ideal = start + step * k
    let best = ideal, score = -Infinity
    if (mode !== 'Even') for (const c of candidates) {
      const distance = Math.abs(ideal - c.t) / step
      if (distance > .45 || c.t < cuts[k-1] + .03 || end - c.t < (count-k)*.03) continue
      if (c.t - cuts[k-1] > 9.99 || end - c.t > (count-k)*9.99) continue
      const [lo,mid,hi,,sustain] = c.f
      const bias = mode === 'Drums' ? lo + hi + 1 - sustain :
        mode === 'Voice' ? mid * 2 + c.x : sustain + c.b * .4
      const rank = bias + Math.log1p(Math.max(0,c.s)) - distance
      if (rank > score) { score = rank; best = c.t }
    }
    cuts.push(Math.max(end - (count-k)*9.99, Math.min(cuts[k-1] + 9.99, best)))
  }
  cuts.push(end)
  return cuts
}

export const scales = {
  Major: [0,2,4,5,7,9,11], Minor: [0,2,3,5,7,8,10],
  Pentatonic: [0,3,5,7,10], Chromatic: Array.from({length:12},(_,i)=>i)
}
export const notes = ['C','C♯','D','D♯','E','F','F♯','G','G♯','A','A♯','B']

// Estimate a single stable pitch. Silence and unpitched transients should
// leave the root unset so the player can choose it by ear.
export function pitchClass(pcm: Float32Array, sr:number) {
  const stride = Math.max(1,Math.floor(sr/11025))
  const n = Math.min(2000, Math.floor(pcm.length/stride))
  const samples = new Float32Array(n)
  let power=0
  for(let i=0;i<n;i++) {
    samples[i]=pcm[i*stride]
    power+=samples[i]**2
  }
  if (n<270 || power/n<.000025) return -1
  const rate=sr/stride
  let best=0,period=0
  for(let lag=Math.floor(rate/1200);lag<=Math.min(n/3,rate/50);lag++) {
    let ab=0,aa=0,bb=0
    for(let i=lag;i<n;i++) {
      const a=samples[i], b=samples[i-lag]
      ab+=a*b; aa+=a*a; bb+=b*b
    }
    const r=2*ab/(aa+bb || 1)
    if(r>best) {best=r;period=lag}
    else if(best>.85 && r<best-.04) break
  }
  return best<.7 ? -1 : Math.round(69+12*Math.log2(rate/period/440))%12
}

export function intervals(scale: keyof typeof scales, count: number, shift=0) {
  const steps = scales[scale]
  // The sampler supports +/-12 semitones. Start on the root and repeat
  // after two octaves to keep all 36 keys playable.
  const root = (shift+12)%12
  const sequence = steps.map(n=>(root+n)%12)
  return Array.from({length:count},(_,i) => sequence[i%steps.length] - (Math.floor(i/steps.length)%2 ? 12 : 0))
}

export function fadeEdges(buffer: AudioBuffer) {
  const n = Math.min(Math.floor(buffer.length / 2), Math.ceil(buffer.sampleRate * .004))
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const a = buffer.getChannelData(ch)
    for (let i=0; i<n; i++) {
      const gain = .5 - .5 * Math.cos(Math.PI * i / n)
      a[i] *= gain
      a[a.length-1-i] *= gain
    }
  }
}
