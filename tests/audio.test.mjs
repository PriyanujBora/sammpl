import test from 'node:test'
import assert from 'node:assert/strict'
import { encodeTake, decodeTake } from '../packages/shared/src/take.ts'
import { encodeWav, wavePeaks, auMonoForAnalysis } from '../packages/audio-engine/src/pcm.ts'
import { CANON, LAYOUTS } from '../packages/shared/src/keys.ts'
import { cleanMix } from '../packages/audio-engine/src/mixer.ts'
import { boundaries, intervals, fadeEdges, pitchClass } from '../packages/audio-engine/src/chops.ts'
import { CRATES, isCrateId, crateById } from '../packages/audio-engine/src/starter.js'
import { PATTERNS, VOICE_NAMES } from '../packages/audio-engine/src/groove.js'
import { trackFor, CRATE_ROTATION } from '../worker/daily.js'

test('chops follow attacks, keep both edges and fall back to even spacing', () => {
  const hits = [{ t: 1.15, s: .9, b: 0, x: .9, f: [.4,.2,.4,.1,0] }]
  assert.deepEqual(boundaries(0,4,4,'Even',hits),[0,1,2,3,4])
  assert.deepEqual(boundaries(0,4,4,'Drums',hits),[0,1.15,2,3,4])
  const full = boundaries(0,79.2,8,'Drums',hits.map(h=>({...h,t:6})))
  assert.ok(full.every((v,k)=>!k || v-full[k-1] <= 9.991))
  for (const mode of ['Drums','Voice','Melody']) {
    const cuts = boundaries(.5,2.8,36,mode,hits)
    assert.equal(cuts.length,37)
    assert.ok(cuts.every((t,i) => !i || t-cuts[i-1] >= .03))
  }
})

test('instrument notes stay in scale and within the pitch engine range', () => {
  const a = Float32Array.from({length:12000}, (_,i)=> Math.sin(i*440*2*Math.PI/48000))
  assert.equal(pitchClass(a,48000),9)
  assert.equal(pitchClass(new Float32Array(12000),48000),-1)
  assert.equal(intervals('Major',16,0-9)[0],3)
  const notes = intervals('Minor',36)
  assert.equal(notes.length,36)
  assert.ok(notes.every(n => Math.abs(n)<=12 && [0,2,3,5,7,8,10].includes((n+12)%12)))
})

test('shared mix settings are bounded and invalid fields never reach audio nodes', () => {
  assert.deepEqual(cleanMix({ 1:{gain:0,pan:50,name:'  Bass  ',send:140,effect:4}, 2:{gain:100},3:{pan:NaN},
    drums:{gain:9000,send:-1,name:2,effect:99},6:{gain:1},main:{gain:120} }),
    {1:{gain:0,pan:50,name:'Bass',effect:4},main:{gain:120}})
})

test('loop edge fades preserve stereo duration, silence the seam and leave the middle alone', () => {
  const data = [new Float32Array(1000).fill(.42),new Float32Array(1000).fill(-.24)]
  const orig = data.map(ch => ch[500])
  fadeEdges({length:1000,sampleRate:48000,numberOfChannels:2,getChannelData:c=>data[c]})
  data.forEach((ch,i)=>{assert.ok(!ch[0] && !ch[999]); assert.equal(ch[500],orig[i])})
})

test('old shared beats retain pad indexes and centisecond timing', () => {
  const beat = decodeTake('k.0.23,m.29.23')
  assert.deepEqual(beat, { events: [{ i: 20, t: 0, d: 750 }, { i: 22, t: 810, d: 750 }], ms: 1560 })
  assert.equal(encodeTake(beat), 'k.0.23,m.29.23')
  assert.equal(decodeTake('invalid'), null)
  assert.equal(decodeTake('10.1.1'), null)
  assert.equal(decodeTake('0.0.0'), null)
  assert.deepEqual([...LAYOUTS[36].join('')], CANON)
  assert.deepEqual([...LAYOUTS[16].join('')].map(key => CANON.indexOf(key)),
    [0,1,2,3,10,11,12,13,20,21,22,23,29,30,31,32])
})

test('waveform and mono analysis use both channels', () => {
  const channels = [Float32Array.of(1, -1, 0, 0), Float32Array.of(1, 1, 0, 0)]
  const buffer = { numberOfChannels: 2, sampleRate: 44100, length: 4, getChannelData: i => channels[i] }
  assert.deepEqual(wavePeaks(buffer, 2), Float32Array.of(1, 0))
  assert.deepEqual(auMonoForAnalysis(buffer), { pcm: Float32Array.of(.5, 0), sr: 22050 })
})

test('audio sharing writes clipped, signed 16-bit PCM', async () => {
  const wav = encodeWav(Float32Array.of(-2, 0, 2), 48000)
  const bytes = Buffer.from(await wav.arrayBuffer())
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF')
  assert.equal(bytes.toString('ascii', 8, 12), 'WAVE')
  assert.equal(bytes.readUInt32LE(24), 48000)
  assert.equal(bytes.readUInt32LE(40), 6)
  assert.deepEqual([44, 46, 48].map(n => bytes.readInt16LE(n)), [-32768, 0, 32767])
})

test('cleared studio crates and daily rotation are valid and aligned', () => {
  assert.equal(CRATES.length, 6)
  const ids = new Set(CRATES.map(c => c.id))
  assert.equal(ids.size, 6)
  for (const c of CRATES) {
    assert.match(c.id, /^au:[0-9a-f]{12}$/)
    assert.equal(isCrateId(c.id), true)
    assert.equal(crateById(c.id).id, c.id)
    assert.equal(c.plucks.length, 10)
    assert.equal(c.chords.length, 10)
    assert.equal(c.chordNames.length, 10)
    assert.equal(c.bass.length, 9)
    assert.ok(PATTERNS.some(p => p.id === c.groove))
  }
  assert.equal(CRATE_ROTATION.length, CRATES.length)
  const days = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'].map(d => trackFor(d).id)
  assert.equal(new Set(days).size, 6)
  for (const p of PATTERNS) {
    for (const [voice, steps] of Object.entries(p.hits)) {
      assert.ok(VOICE_NAMES.includes(voice), voice)
      assert.equal(steps.length, 16)
    }
  }
})
