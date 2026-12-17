import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { effects, trackColors } from '@samppl/audio-engine/src/mixer'
import { workbench as useDesk, type Bridge, type Desk, type Page } from '../workbench'
import { Slicer } from './Slicer'

const paths = {
  Chop: 'M3 9v6m4-10v14m5-17v20m5-16v12m4-9v6',
  Mixer: 'M4 3v9m0 6v3M12 3v2m0 6v10m8-18v10m0 6v2M1 14h6v3H1zM9 6h6v3H9zm8 8h6v3h-6z',
  Effects: 'M3 17h3c2.5 0 3.5-10 6-10s3.5 10 6 10h3',
  Export: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  Undo: 'M9 4 3 10l6 6M3 10h11a6 6 0 0 1 6 6v3',
  Redo: 'M15 4l6 6-6 6m6-6H10a6 6 0 0 0-6 6v3',
  Perform: 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  Close: 'M5 5l14 14M5 19 19 5'
}
// Pop palette tokens only (DESIGN_GUIDE.md: no purple).
const tone: Record<Page, string> = {
  Chop: 'var(--pop-cyan)',
  Mixer: 'var(--pop-pink)',
  Effects: 'var(--pop-green)',
  Export: 'var(--pop-yellow)'
}
const eras: [string, string][] = [
  ['', 'Off'],
  ['sp', 'SP-1200'],
  ['mpc', 'MPC60'],
  ['sk', 'SK-1'],
  ['vinyl', 'Vinyl']
]

function Icon({ name }: { name: keyof typeof paths }) {
  return <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d={paths[name]} /></svg>
}

type Props = { d: Desk; run: Bridge['run']; close: () => void }

function Undo({ d, run }: Props) {
  return <>{(['Undo', 'Redo'] as const).map(key =>
    <button key={key} aria-label={key} title={key} disabled={d.recording || (key === 'Undo' ? !d.undo : !d.redo)} onClick={() => run(key.toLowerCase())}>
      <Icon name={key} />
    </button>
  )}</>
}

function Effects({ d, run }: Props) {
  const { c, s, e } = d.fx
  const padEffect = d.mix.pads?.effect || 0
  const [original, setOriginal] = useState(false)
  const change = (fx: Desk['fx'], effect?: number) => {
    setOriginal(false)
    run('shape', fx)
    if (effect !== undefined) run('mix', { id: 'pads', value: { effect } })
  }
  const presets: [string, number, number, string, number][] = [
    ['Clean', 0, 0, '', 0],
    ['Lo-fi', -12, 14, 'vinyl', 0],
    ['Underwater', -32, 46, '', 1],
    ['Telephone', 23, 5, 'sp', 2],
    ['Cassette', -8, 17, '', 3],
    ['Stutter', 0, 10, '', 4],
    ['Space', -12, 81, '', 5]
  ]
  const pick = (n: number) => { const [, nc, ns, ne, nf] = presets[n]; change({ c: nc, s: ns, e: ne }, nf) }
  const activeFx = !!(c || s || e || padEffect)
  const drag = (ev: PointerEvent) => {
    const rect = ev.currentTarget.getBoundingClientRect()
    const rawX = Math.round(200 * (ev.clientX - rect.left) / rect.width - 100)
    const x = Math.abs(rawX) < 5 ? 0 : Math.max(-100, Math.min(100, rawX))
    const y = Math.max(0, Math.min(100, Math.round(100 * (rect.bottom - ev.clientY) / rect.height)))
    change({ c: x, s: y, e })
  }
  const px = (c + 100) / 2
  const py = 100 - s
  return <>
    <div className="wb-line">
      {presets.map(([name, x, y, era, f], i) =>
        <button key={name} aria-pressed={c === x && s === y && e === era && padEffect === f} onClick={() => pick(i)}>{name}</button>
      )}
    </div>
    <div className="fx-xy" style={{ '--px': `calc(16px + (100% - 32px) * ${px / 100})`, '--py': `calc(16px + (100% - 32px) * ${py / 100})` } as CSSProperties}
      onPointerDown={ev => { ev.currentTarget.setPointerCapture(ev.pointerId); drag(ev) }}
      onPointerMove={ev => { if (ev.currentTarget.hasPointerCapture(ev.pointerId)) drag(ev) }}>
      <span>Dark</span><span>Bright</span><span>Space</span><span>Dry</span>
      <i style={{ left: `calc(16px + (100% - 32px) * ${px / 100})`, top: `calc(16px + (100% - 32px) * ${py / 100})` }} />
    </div>
    <div className="wb-line wb-controls">
      <label>
        <span>Colour</span>
        <input aria-label="Colour" type="range" min={-100} max={100} value={c}
          style={{ '--fill': px + '%' } as CSSProperties}
          onDoubleClick={() => change({ ...d.fx, c: 0 })}
          onChange={ev => {
            const v = +ev.target.value
            change({ ...d.fx, c: Math.abs(v) < 5 ? 0 : v })
          }} />
        <output>{c > 0 ? '+' + c : c}</output>
      </label>
      <label>
        <span>Space</span>
        <input aria-label="Space" type="range" min={0} max={100} value={s}
          style={{ '--fill': s + '%' } as CSSProperties}
          onDoubleClick={() => change({ ...d.fx, s: 0 })}
          onChange={ev => change({ ...d.fx, s: +ev.target.value })} />
        <output>{s}%</output>
      </label>
    </div>
    <div className="wb-section">
      <span className="wb-label">Era</span>
      <div className="wb-line">
        {eras.map(([id, label]) =>
          <button key={id || 'clean'} aria-pressed={e === id} onClick={() => change({ ...d.fx, e: id })}>{label}</button>
        )}
      </div>
    </div>
    <div className="wb-line">
      <button onClick={() => run('listen', d.selected)}>▶ Pad {d.pads.find(p => p.i === d.selected)?.label}</button>
      <button aria-pressed={original} onClick={() => { run('bypass', !original); setOriginal(!original) }}>
        {original ? 'Bypassed' : 'Bypass'}
      </button>
      {activeFx && <button className="wb-end" onClick={() => pick(0)}>Reset</button>}
    </div>
    {!d.local && <p>Affects your added sounds only.</p>}
  </>
}

function Meter({ id, bridge }: { id: string; bridge: Bridge }) {
  const el = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let raf = 0, level = 0, overload = 0
    const paint = () => {
      const peak = bridge.peak(id)
      level = Math.max(level * .91, peak)
      if (peak >= 1) overload = 30
      if (el.current) {
        el.current.style.setProperty('--level', Math.min(1, Math.sqrt(level)).toString())
        el.current.classList.toggle('over', overload-- > 0)
      }
      raf = requestAnimationFrame(paint)
    }
    paint()
    return () => cancelAnimationFrame(raf)
  }, [id, bridge])
  return <div className="wb-meter" ref={el}><i /></div>
}

function Mixer({ d, run, bridge }: Props & { bridge: Bridge }) {
  const [id, select] = useState(d.tracks[0]?.id || '1')
  const rows = d.tracks.length ? d.tracks : [{ id: '1', color: tone.Mixer, name: 'Live pads', mute: false }]
  const channels = [...rows, { id: 'main', name: 'Master', color: '#8BEA3A', mute: false }]
  const tracks = rows.filter(t => t.id !== 'drums')
  const selected = tracks.find(t => t.id === id) || tracks[0]
  const index = tracks.indexOf(selected)
  const free = ['1', '2', '3', '4', '5'].find(i => !tracks.some(t => t.id === i))
  const edit = (cid: string, value: object) => run('mix', { id: cid, value })
  const cmd = (c: string, dest?: string) => run('track', { cmd: c, id: selected.id, dest })
  return <>
    <div className="wb-channels">
      {channels.map(({ id: cid, name, color, mute }) => {
        const m = d.mix[cid] || {}, main = cid === 'main'
        const gain = m.gain ?? 100
        const pan = m.pan || 0
        const send = m.send || 0
        return <div key={cid} className={'wb-strip' + (main ? ' master' : '')} style={{ '--accent': color } as CSSProperties}>
          <b>{name}</b>
          <output>{gain}%</output>
          <div className="wb-fader">
            <input type="range" aria-label={name + ' volume'} min="0" max="150" value={gain}
              style={{ '--fill': (gain / 150 * 100) + '%' } as CSSProperties}
              onDoubleClick={() => edit(cid, { gain: 100 })}
              onChange={ev => edit(cid, { gain: +ev.target.value })} />
            <Meter bridge={bridge} id={cid} />
          </div>
          {main ? <small>Limiter on</small> : <>
            <div className="wb-line">{d.hasBeat && <>
              <button aria-label={'Mute ' + name} aria-pressed={mute} onClick={() => run('track', { cmd: 'mute', id: cid })}>M</button>
              <button aria-label={'Solo ' + name} aria-pressed={d.solo === cid} onClick={() => run('track', { cmd: 'solo', id: cid })}>S</button>
            </>}</div>
            <label>
              <span>Pan <i>{pan === 0 ? 'C' : pan < 0 ? 'L' + Math.abs(pan) : 'R' + pan}</i></span>
              <input type="range" aria-label={name + ' pan'} min="-100" max="100" value={pan}
                style={{ '--fill': ((pan + 100) / 2) + '%' } as CSSProperties}
                onDoubleClick={() => edit(cid, { pan: 0 })}
                onChange={ev => edit(cid, { pan: +ev.target.value })} />
            </label>
            <label>
              <span>Echo <i>{send}%</i></span>
              <input type="range" aria-label={name + ' echo'} min="0" max="100" value={send}
                style={{ '--fill': send + '%' } as CSSProperties}
                onChange={ev => edit(cid, { send: +ev.target.value })} />
            </label>
            <select aria-label={name + ' effect'} value={m.effect || 0} onChange={ev => edit(cid, { effect: +ev.target.value })}>
              {effects.map((n, k) => <option key={n} value={k}>{n}</option>)}
            </select>
          </>}
        </div>
      })}
    </div>
    {d.solo && <button onClick={() => run('track', { cmd: 'solo', id: d.solo })}>Clear solo</button>}
    {d.hasBeat && selected && <div className="wb-track-edit">
      <div className="wb-line">
        <select aria-label="Edit track" value={selected.id} onChange={ev => select(ev.target.value)}>
          {tracks.map(t => <option key={t.id} value={t.id}>Track {t.id}</option>)}
        </select>
        <input key={selected.id} type="text" aria-label="Track name" maxLength={24} placeholder={selected.name}
          defaultValue={d.mix[selected.id]?.name || ''} onChange={ev => edit(selected.id, { name: ev.target.value })} />
        <div className="wb-swatches">
          {trackColors.map((color, k) =>
            <button aria-label={'Colour ' + (k + 1)} key={color} className="wb-swatch" style={{ background: color }}
              aria-pressed={selected.color === color} onClick={() => edit(selected.id, { color })} />
          )}
        </div>
      </div>
      <div className="wb-line">
        <button disabled={!index} onClick={() => { cmd('swap', tracks[index - 1].id); select(tracks[index - 1].id) }}>← Move</button>
        <button disabled={index === tracks.length - 1} onClick={() => { cmd('swap', tracks[index + 1].id); select(tracks[index + 1].id) }}>Move →</button>
        <button disabled={!free} onClick={() => cmd('copy', free)}>Duplicate</button>
        <button disabled={!index} onClick={() => cmd('merge', tracks[index - 1].id)}>Merge left</button>
        <small className="wb-end">{d.detected ? '~' + d.detected + ' BPM' : d.bpm + ' BPM'}{d.scaleKey ? ' · ' + d.scaleKey : ''}</small>
      </div>
    </div>}
  </>
}

function Export({ d, run, bridge }: Props & { bridge: Bridge }) {
  const [rate, setRate] = useState(48000)
  const [bits, setBits] = useState(24)
  const [target, setTarget] = useState(d.looped ? 'Loop' : d.hasBeat ? 'Beat' : 'Pad')
  const [from, setFrom] = useState(1), [to, setTo] = useState(d.beats)
  const [fade, setFade] = useState(true), [busy, setBusy] = useState(false), [message, setMessage] = useState('')
  const options = ['Pad', ...(d.hasBeat ? [d.looped ? 'Loop' : 'Beat', 'Region'] : []), ...(d.song ? ['Song'] : [])]

  if (!d.local) {
    return <>
      <p>Streamed songs can’t export audio. Export MIDI for your DAW, or import your own audio for WAVs.</p>
      <div className="wb-line">
        <button className="wb-primary" disabled={!d.hasBeat} onClick={() => run('package', 'MIDI')}>Download MIDI</button>
      </div>
    </>
  }

  async function save() {
    setBusy(true); setMessage('')
    try {
      await bridge.bounce({ target, rate, bits, from, to, fade })
      setMessage('WAV saved.')
    } catch (err) { setMessage(err instanceof Error ? err.message : 'Could not render this sound.') }
    finally { setBusy(false) }
  }
  return <>
    <div className="wb-section">
      <span className="wb-label">Audio WAV</span>
      <div className="wb-line">
        {options.map(o =>
          <button key={o} aria-pressed={o === target} onClick={() => setTarget(o)}>
            {o === 'Pad' ? 'Pad ' + d.pads.find(p => p.i === d.selected)?.label : o}
          </button>
        )}
      </div>
    </div>
    {target === 'Region' && <div className="wb-line">
      <label>First beat <input type="number" min={1} max={to} value={from} onChange={ev => setFrom(+ev.target.value)} /></label>
      <label>Last beat <input type="number" min={from} max={d.beats} value={to} onChange={ev => setTo(+ev.target.value)} /></label>
    </div>}
    <div className="wb-line">
      <div className="wb-seg" role="group" aria-label="Sample rate">
        {[44100, 48000].map(r =>
          <button key={r} type="button" aria-pressed={rate === r} onClick={() => setRate(r)}>{r === 44100 ? '44.1 kHz' : '48 kHz'}</button>
        )}
      </div>
      <div className="wb-seg" role="group" aria-label="Bit depth">
        {[16, 24].map(b =>
          <button key={b} type="button" aria-pressed={bits === b} onClick={() => setBits(b)}>{b}-bit</button>
        )}
      </div>
      <button type="button" aria-pressed={fade} onClick={() => setFade(!fade)}>Smooth edges</button>
    </div>
    <p>WAV · {d.bpm} BPM{d.scaleKey ? ' · ' + d.scaleKey : ''}{d.solo ? ' · solo is monitoring only' : ''}</p>
    {d.needsConsent && <label className="wb-consent"><input type="checkbox" onChange={() => run('attest')} /> I own this recording or have permission to export it.</label>}
    <div className="wb-line">
      <button className="wb-primary" disabled={busy || d.needsConsent || (target === 'Region' && (from < 1 || to > d.beats || from > to))} onClick={save}>
        {busy ? 'Rendering…' : 'Download WAV'}
      </button>
      {message && <small role="status">{message}</small>}
    </div>
    <div className="wb-section">
      <span className="wb-label">More formats</span>
      <div className="wb-line">
        <button onClick={() => run('package', 'Kit')}>Pad kit · ZIP</button>
        {d.looped && <button onClick={() => run('package', 'Stems')}>Tracks &amp; mix · ZIP</button>}
        {d.hasBeat && <button onClick={() => run('package', 'MIDI')}>MIDI</button>}
        {d.folderSupported && <button onClick={() => run('package', 'Folder')}>
          {d.folderName ? 'Folder: ' + d.folderName : 'Pick DAW folder'}
        </button>}
      </div>
    </div>
  </>
}

function Panel({ page, bridge, d, close }: { page: Page; bridge: Bridge; d: Desk; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const { run } = bridge
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    if (page === 'Export' || page === 'Mixer') run('analyze')
    return () => { dialog.close(); if (page === 'Mixer' || page === 'Effects') run('commitMix') }
  }, [page, run])
  const props = { d, run, bridge, close }
  return createPortal(<dialog ref={ref} className="wb-panel" aria-label={page} onCancel={close}
    onClick={ev => { if (ev.target === ref.current) close() }} style={{ '--accent': tone[page] } as CSSProperties}>
    <div>
      <header>
        <Icon name={page} /><h2>{page === 'Effects' ? 'FX' : page}</h2>
        <div className="wb-line wb-end">
          {d.ready && <button className="wb-play" onClick={() => run('play')}>{d.playing ? '■ Stop' : d.hasBeat ? '▶ Beat' : '▶ Pad'}</button>}
          {page !== 'Export' && <Undo {...props} />}
          <button aria-label="Close" onClick={close}><Icon name="Close" /></button>
        </div>
      </header>
      <div className="wb-body">
        {page === 'Chop' && <Slicer key={d.pads.map(p => p.i).join(',')} {...props} />}
        {page === 'Effects' && <Effects {...props} />}
        {page === 'Mixer' && <Mixer {...props} />}
        {page === 'Export' && <Export {...props} />}
      </div>
    </div>
  </dialog>, document.body)
}

export function Workbench() {
  const { bridge, page, open } = useDesk()
  if (!bridge) return null
  const d = bridge.read(), run = bridge.run
  const close = () => open(null)
  const pages: Page[] = []
  if (d.pads.length) pages.push('Chop', 'Effects')
  if (d.local && d.ready) pages.push('Mixer')
  if ((d.local && d.ready) || d.hasBeat) pages.push('Export')
  const fxActive = !!(d.fx.c || d.fx.s || d.fx.e || d.mix.pads?.effect)
  return <>
    <div className="wb-tools" role="toolbar" aria-label="Sampler tools">
      {!d.performance && <>
        <span className="wb-undo"><Undo d={d} run={run} close={close} /></span>
        {pages.map(p =>
          <button key={p} id={'wb' + p} aria-label={p} title={p} aria-haspopup="dialog" disabled={d.recording}
            className={p === 'Effects' && fxActive ? 'is-lit' : undefined}
            style={{ '--accent': tone[p] } as CSSProperties} onClick={() => open(p)}>
            <Icon name={p} />
            <span>{p === 'Effects' ? 'FX' : p}</span>
          </button>
        )}
      </>}
      {d.performance && typeof navigator.vibrate === 'function' && <button aria-pressed={d.vibrate} onClick={() => run('vibrate')}>Haptics</button>}
      <button aria-label={d.performance ? 'Exit performance' : 'Performance mode'} title="Performance mode" id="performBtn" onClick={() => run('perform')}>
        <Icon name={d.performance ? 'Close' : 'Perform'} />{d.performance && ' Exit'}
      </button>
    </div>
    {page && pages.includes(page) && <Panel key={page} page={page} bridge={bridge} d={d} close={close} />}
  </>
}
