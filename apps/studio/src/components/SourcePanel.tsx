import { SplitDialog } from './SplitDialog'

export function SourcePanel() {
  return <>
    <section className="screen">
      <div className="source-head">
        <div className="np">
        <div className="np-title" id="videoTitle">Loading…</div>
        <div className="np-sub" id="videoSub">&#160;</div>
      </div>
        <div className="src-tabs" id="srcTabs" hidden></div>
        <SplitDialog />
      </div>
      <div className="player-frame"><div id="player0"></div><div className="sc-screen" id="scScreen"></div><div className="au-screen" id="auScreen" aria-hidden="true"><canvas className="au-wave" id="auWave"></canvas><span className="au-live"><i></i>Recording</span></div><div className="map-slot" id="mapSlot"></div><div className="src-card" id="srcCard">
        <div className="src-title">What do you want to sample?</div>
        <div className="src-stickers">
          <button type="button" className="dock-side src-side" id="srcUpload" aria-label="Upload an audio file">
            <span className="dock-ico" style={{ "--pop": "var(--pop-yellow)" } as React.CSSProperties}><svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2"/><path d="M7 9l5 -5l5 5"/><path d="M12 4l0 12"/></svg></span>
            <span>Upload</span>
          </button>
          <div className="src-micwrap">
            <button type="button" className="mic-btn src-mic" id="srcRecord" aria-label="Record a sound">
              <svg className="mic-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1 -6 0z"/><path d="M5 10a7 7 0 0 0 14 0"/><path d="M12 17v4"/><path d="M8 21h8"/></svg>
            </button>
            <span className="src-cap">Record</span>
          </div>
          <button type="button" className="dock-side src-side" id="srcSong" aria-label="Find a song">
            <span className="dock-ico" style={{ "--pop": "var(--pop-cyan)" } as React.CSSProperties}><svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 10m-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0"/><path d="M21 21l-6 -6"/></svg></span>
            <span>Song</span>
          </button>
        </div>
        <div className="src-foot">
          <button type="button" className="src-link" id="srcResume" hidden><svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v16l13 -8z"/></svg><span>Continue</span></button>
          <button type="button" className="src-link" id="srcBeats"><svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17a3 3 0 1 0 6 0a3 3 0 0 0 -6 0"/><path d="M13 17a3 3 0 1 0 6 0a3 3 0 0 0 -6 0"/><path d="M9 17v-13h10v13"/><path d="M9 8h10"/></svg><span>My samppls</span><i className="src-count" id="srcBeatsCount" hidden>0</i></button>
        </div>
        <div className="src-hint">any sound, any file, any song<span className="src-hint-drop"> · or drop a file here</span></div>
      </div></div>
      <div className="video-hint" id="videoHint" aria-live="polite"></div>
    </section>
  </>
}
