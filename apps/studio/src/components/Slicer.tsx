import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { boundaries, scales, notes, type Mode } from '@samppl/audio-engine/src/chops'
import type { Bridge, Desk } from '../workbench'

type Props = { d:Desk; run: Bridge['run']; close:()=>void }
const clamp = (n:number,a:number,b:number) => Math.max(a,Math.min(n,b))
const pct = (n:number) => (100*n)+'%'
// The pads' own cuts, when they already join end to end in key order (what Set pads
// leaves behind). Reopening Chop then shows them instead of fresh even cuts.
function currentCuts(pads: Desk['pads'], n: number) {
  const list = pads.slice(0, n)
  if (list.length < 2) return null
  for (let k = 0; k < list.length - 1; k++) {
    const a = list[k], b = list[k+1]
    if (!(b.at > a.at) || Math.abs(a.at + a.length - b.at) > .015) return null
  }
  const last = list[list.length-1]
  return [...list.map(p => p.at), last.at + last.length]
}

function Seconds({label,value,update}:{label:string;value:number;update:(n:number)=>void}) {
  const [draft,setDraft] = useState<string|null>(null)
  return <label>{label}<input type="number" min="0" step=".001" inputMode="decimal"
    value={draft??+value.toFixed(3)}
    onChange={e=>setDraft(e.target.value)}
    onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur()}}
    onBlur={()=>{if(draft && Number.isFinite(+draft))update(+draft);setDraft(null)}}/></label>
}

export function Slicer({d,run,close}:Props) {
  const {duration, pads} = d
  const max = Math.min(pads.length, Math.floor(duration/.03))
  const [mode,setMode] = useState<Mode>('Even')
  const [active,setActive] = useState(0)
  const [cuts,setCuts] = useState(()=>currentCuts(pads,max) || boundaries(0,Math.min(duration,max*9.9),max,mode,d.candidates))
  const [zoom,setZoom] = useState(1)
  const [left,setLeft] = useState(0)
  const [scale,setScale] = useState<keyof typeof scales>('Minor')
  const [root,setRoot] = useState(-1)
  const [note,setNote] = useState(d.pitch)
  useEffect(()=>{setNote(d.pitch)},[d.pitch,d.selected])
  const [tab,setTab] = useState<'Slice'|'Instrument'>('Slice')
  const [drag,setDrag] = useState(-1)
  const board = useRef<HTMLDivElement>(null)
  const wave = useRef<HTMLCanvasElement>(null)
  const lastSound = useRef(0)
  const count = cuts.length-1
  const selected = pads.find(p=>p.i===d.selected) || pads[0]
  const end = cuts[count]
  const span = duration/zoom
  const position = (n:number) => pct((n-left)/span)
  const start = cuts[active]
  const length = cuts[active+1]-start
  const preview = (index:number, c=cuts) => {
    setActive(index)
    run('audition',{ start:c[index],end:c[index+1] })
  }
  useEffect(()=>()=>{ run('endPreview') },[run])
  useEffect(()=>{
    const canvas = wave.current
    if(!canvas) return
    const paint = () => {
      const w=canvas.width=Math.round(canvas.clientWidth*2)
      const h=canvas.height=Math.round(canvas.clientHeight*2)
      const ctx=canvas.getContext('2d')!
      let k=0
      for(let x=0;x<w;x+=5){
        const t=left+x/w*span
        while(k<count-1 && t>=cuts[k+1]) k++
        const peaks=d.peaks
        const first=Math.floor(t/duration*peaks.length)
        const until=Math.ceil((t+5/w*span)/duration*peaks.length)
        let value=.012
        for(let b=first;b<until;b++) value=Math.max(value,peaks[b] || 0)
        ctx.fillStyle=t<cuts[0]||t>end?'#474754':pads[k].color
        ctx.globalAlpha=k===active?1:.74
        ctx.fillRect(x,h*(.5-.4*value),3,h*.8*value)
      }
    }
    const observer = new ResizeObserver(paint)
    observer.observe(canvas)
    paint()
    return ()=>observer.disconnect()
  },[d.peaks,active,cuts,count,end,duration,left,span,tab])
  const move = (index:number, value:number, hear=true) => {
    const next = cuts.slice()
    next[index] = clamp(value,index===0?0:next[index-1]+.03,index===count?duration:next[index+1]-.03)
    setCuts(next)
    if(hear && performance.now()-lastSound.current>130) {
      lastSound.current=performance.now()
      preview(Math.min(count-1,index),next)
    }
  }
  const point = (e:PointerEvent) => {
    const rect=board.current!.getBoundingClientRect()
    return left+clamp((e.clientX-rect.left)/rect.width,0,1)*span
  }
  const zoomTo = (z:number, at=start+length/2) => {
    const next = clamp(z,1,Math.min(512,Math.max(1,duration/.08)))
    setZoom(next)
    setLeft(clamp(at-duration/next/2,0,duration-duration/next))
  }
  const fingers=useRef(new Map<number,number>())
  const distance = () => Math.abs([...fingers.current.values()][1]-[...fingers.current.values()][0])
  const recut = (style:Mode,n=count,a=cuts[0],b=end) => {
    if (b-a<n*.03) { a=0; b=duration }
    setMode(style)
    setCuts(boundaries(a,Math.min(b,a+n*9.9),n,style,d.candidates))
    setActive(0)
    zoomTo(1)
  }
  if(!selected) return null
  const fit = (bars:number) => bars*240/d.bpm * 2**(selected.pitch/12)/selected.length
  return <>
    <div className="wb-line">
      {(['Slice','Instrument'] as const).map(t=><button key={t} aria-pressed={tab===t} onClick={()=>setTab(t)}>{t==='Slice'?'Chop to pads':'Play as instrument'}</button>)}
      <small className="wb-end">{duration.toFixed(2)} s · {d.bpm} BPM</small>
    </div>
    {tab==='Instrument' ? <>
      <h3>Turn pad {selected.label} into a keyboard</h3>
      <div className="wb-keys">{pads.map(p=><button key={p.i} style={{'--accent':p.color} as CSSProperties} aria-pressed={p.i===selected.i} onClick={()=>run('listen',p.i)}>{p.label}</button>)}</div>
      <div className="wb-line">{(Object.keys(scales) as (keyof typeof scales)[]).map(s=><button key={s} aria-pressed={scale===s} onClick={()=>setScale(s)}>{s}</button>)}</div>
      <div className="wb-line">
        <label>Source note<select value={note} onChange={e=>setNote(+e.target.value)}>
          <option value={-1}>By ear</option>
          {notes.map((v,k)=><option key={v} value={k}>{v}{k===d.pitch?' · est.':''}</option>)}
        </select></label>
        <label>Play in<select value={note<0?-1:root} disabled={note<0} onChange={e=>setRoot(+e.target.value)}>
          <option value={-1}>Original</option>
          {notes.map((v,k)=><option key={v} value={k}>{v}</option>)}
        </select></label>
      </div>
      <div className="wb-line"><button className="wb-primary" onClick={()=>{run('instrument',{scale,shift:root<0||note<0?0:root-note});close()}}>Map {pads.length} pads</button></div>
      <h3>Fit pad {selected.label} to tempo</h3>
      <div className="wb-line">{[1,2,4,8].map(n=><button key={n} disabled={fit(n)<.5||fit(n)>4||fit(n)*selected.length>9.95} onClick={()=>run('fit',n)}>{n} bar{n>1?'s':''}</button>)}</div>
    </> : max<2 ? <p>Too short to chop. Try Play as instrument.</p> : <>
      <div className="wb-line">
        {(['Even','Drums','Melody','Voice'] as const).map(m=><button key={m} aria-pressed={m===mode} onClick={()=>recut(m)}>{m}</button>)}
        <select className="wb-end" aria-label="Slice count" value={count} onChange={e=>recut(mode,+e.target.value)}>
          {[...new Set([2,4,8,16,max])].filter(n=>n<=max).map(n=><option value={n} key={n}>{n} slices</option>)}
        </select>
      </div>
      <div className="slice-board" ref={board} onPointerDown={e=>{
        fingers.current.set(e.pointerId,e.clientX)
        board.current!.setPointerCapture(e.pointerId)
        if(fingers.current.size>1) {setDrag(-1);return}
        const t=point(e)
        const rect=board.current!.getBoundingClientRect()
        const tolerance=e.clientY>rect.bottom-28?9:Math.min(4,rect.width/count*.15)
        const edge=cuts.findIndex(c=>Math.abs(c-t)*rect.width/span<tolerance)
        if(edge>=0) setDrag(edge)
        else if(t>=cuts[0] && t<end) preview(cuts.findIndex(c=>c>t)-1)
        else {
          const width=end-cuts[0]
          const x=clamp(t-width/2,0,duration-width)
          recut(mode,count,x,x+width)
        }
      }} onPointerMove={e=>{
        if(!fingers.current.has(e.pointerId)) return
        const before=distance()
        fingers.current.set(e.pointerId,e.clientX)
        if(fingers.current.size===2 && before>10) zoomTo(zoom*distance()/before,left+span/2)
        else if(drag>=0) move(drag,point(e))
      }} onLostPointerCapture={e=>{fingers.current.delete(e.pointerId);setDrag(-1)}}>
        <canvas ref={wave} />
        {cuts.slice(0,-1).map((v,k)=><div key={k} style={{left:position(v),width:pct((cuts[k+1]-v)/span),'--accent':pads[k].color} as CSSProperties} className={'slice-zone'+(active===k?' selected':'')}><b>{pads[k].label}</b></div>)}
        {cuts.map((v,k)=><i key={k} className={drag===k?'moving':''} style={{left:position(v)}}/>)}
      </div>
      <div className="wb-line slice-zoom">
        <button aria-label="Zoom out" onClick={()=>zoomTo(zoom/2)}>−</button>
        <input aria-label="Scroll waveform" type="range" min={0} step="any" max={Math.max(0,duration-span)} disabled={zoom===1} value={left}
          style={{'--fill':(zoom===1?0:left/Math.max(.001,duration-span)*100)+'%'} as CSSProperties}
          onChange={e=>setLeft(+e.target.value)} />
        <button aria-label="Zoom in" onClick={()=>zoomTo(zoom*2)}>+</button>
        <button onClick={()=>zoomTo(zoom===1?duration/length/1.6:1)}>{zoom===1?'Focus slice':'Whole sound'}</button>
      </div>
      <div className="wb-keys">{pads.slice(0,count).map((p,k)=><button key={p.i} style={{'--accent':p.color} as CSSProperties} aria-pressed={k===active} onClick={()=>{preview(k);if(zoom>1) zoomTo(zoom,(cuts[k]+cuts[k+1])/2)}}>{p.label}</button>)}</div>
      <div className="wb-line slice-range">
        <button onClick={()=>preview(active)}>▶ {pads[active]?.label}</button>
        <Seconds label="Start" value={start} update={v=>move(active,v,false)}/>
        <Seconds label="End" value={cuts[active+1]} update={v=>move(active+1,v,false)}/>
        <small>{length.toFixed(2)} s</small>
      </div>
      {cuts.slice(1).some((v,k)=>v-cuts[k]>9.995)&&<p role="alert">Slice limit is 9.99 s — tighten edges or add slices.</p>}
      <div className="wb-line">
        <button onClick={()=>recut(mode,count,selected.at,selected.at+selected.length)} disabled={selected.length<count*.03}>Use pad {selected.label}</button>
        <button onClick={()=>recut(mode,count,0,duration)}>Reset</button>
        <button className="wb-primary wb-end" disabled={cuts.slice(1).some((v,k)=>v-cuts[k]>9.995)} onClick={()=>{
          run('chop',pads.slice(0,count).map((p,k)=>({index:p.i,start:cuts[k],end:cuts[k+1]})));close()
        }}>Set {count} pads</button>
      </div>
    </>}
  </>
}
