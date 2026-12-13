import test from 'node:test'
import assert from 'node:assert/strict'
import { encodeTake, decodeTake } from '../packages/shared/src/take.ts'
import { encodeWav, wavePeaks, auMonoForAnalysis } from '../packages/audio-engine/src/pcm.ts'
import { CANON, LAYOUTS } from '../packages/shared/src/keys.ts'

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
