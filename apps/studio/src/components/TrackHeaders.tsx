import { workspace as useWorkspace } from '../workspace'

function Volume() { return <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 8a5 5 0 0 1 0 8"/><path d="M6 15h-2a1 1 0 0 1 -1 -1v-4a1 1 0 0 1 1 -1h2l3.5 -4.5a.8 .8 0 0 1 1.5 .5v14a.8 .8 0 0 1 -1.5 .5l-3.5 -4.5"/></svg> }
function Muted() { return <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15h-2a1 1 0 0 1 -1 -1v-4a1 1 0 0 1 1 -1h2l3.5 -4.5a.8 .8 0 0 1 1.5 .5v14a.8 .8 0 0 1 -1.5 .5l-3.5 -4.5"/><path d="M16 10l4 4m0 -4l-4 4"/></svg> }
function Trash() { return <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7l16 0"/><path d="M10 11l0 6"/><path d="M14 11l0 6"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2 -2l1 -12"/><path d="M9 7v-3a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v3"/></svg> }



function Mute({ muted, track }: { muted: boolean; track?: number }) {
  const action = muted ? 'Unmute' : 'Mute'
  return <button type="button" data-act={track ? 'mute' : 'dmute'} className="ly-ico"
    aria-pressed={muted} aria-label={action + (track ? ' track ' + track : ' the drums')} data-tip={action}>
    {muted ? <Muted /> : <Volume />}
  </button>
}

export function TrackHeaders() {
  const timeline = useWorkspace(state => state.timeline)
  const drums = timeline?.drums
  return <div className="track-headers" hidden={!timeline}>
    {timeline?.tracks.map(t => {
      const keys = t.keys.length ? ' · keys ' + t.keys.slice(0, 8).join(' ') : ''
      const tip = t.live ? 'Recording into this track now' : (drums ? 'Record into this track' : 'Select its hits') + keys
      return <div key={t.id} data-l={t.id} style={{ '--c': t.color } as React.CSSProperties}
        className={'track-header' + (t.muted ? ' is-muted' : '') + (t.live ? ' is-live' : '') + (t.selected ? ' is-sel' : '')}>
        <button type="button" data-act="pick" className="ly-pick" data-tip={tip}
          aria-label={'Select track ' + t.id + ', ' + t.count + ' hits'}>
          <span className="ly-dot" aria-hidden="true" />
          <span className="ly-name">{t.name}</span>
          <span className="ly-n">{t.live ? 'rec' : t.count}</span>
        </button>
        {t.pattern && <button type="button" data-act="pat" className={'ly-pat' + (t.pattern === 'A' ? '' : ' is-on')}
          aria-label={'Track ' + t.id + ' plays pattern ' + t.pattern + ', switch to ' + t.next}
          data-tip={'Pattern ' + t.pattern + ' · tap for ' + t.next + (timeline.touch ? '' : ' · , and .')}>{t.pattern}</button>}
        {!t.live && <Mute muted={t.muted} track={t.id} />}
        {!t.live && t.count > 0 && <button type="button" data-act="del" className="ly-ico ly-del"
          aria-label={'Clear track ' + t.id + (t.pattern && t.pattern !== 'A' ? ' pattern ' + t.pattern : '')}
          data-tip={'Clear this track' + (t.pattern && t.pattern !== 'A' ? '’s pattern ' + t.pattern : '')}><Trash /></button>}
      </div>
    })}
    {drums && <div className={'track-header ly-drums' + (drums.name && drums.muted ? ' is-muted' : '')}
      style={{ '--c': 'var(--pop-orange)' } as React.CSSProperties}>
      <button type="button" data-act="dpat" className="ly-pick" data-tip={drums.name ? 'Next groove' : 'Add the drums'}>
        <span className="ly-dot" aria-hidden="true" /><span className="ly-name">{drums.name ? 'Drums · ' + drums.name : '+ Drums'}</span>
      </button>
      {drums.name && <Mute muted={drums.muted} />}
    </div>}
  </div>
}
