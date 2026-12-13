import { KeyHeading, KeyControls } from './KeyControls'

export function KeyEditor() {
  return <>
    <section className="info" aria-label="Key editor">
      <div className="info-empty" aria-hidden="true">
        <span className="info-empty-wave"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>
        <span>Your key map shows up here</span>
      </div>
      <div className="timeline" id="timeline">
        <div className="tl-map" id="tlMap">
          <div className="tl-track" id="tlTrack"><canvas className="tl-wave" id="tlWave" aria-hidden="true"></canvas></div>
          <div className="tl-times"><span id="tlStart">0:00</span><div className="tl-over" id="tlOver" aria-hidden="true" data-tip="Slide the window to move along · pull its edges to zoom"><canvas className="tl-over-wave" id="tlOverWave"></canvas><div className="tl-win" id="tlWin"></div></div><span id="tlEnd">0:00</span><button type="button" className="tl-fit" id="tlFit" hidden aria-label="Show the whole sound"><svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16"/><path d="M7 9l-3 3l3 3"/><path d="M17 9l3 3l-3 3"/></svg><span>Whole sound</span></button></div>
        </div>
      </div>

      <KeyHeading />
      <div className="editor">
        <span className="ed-cap" id="edKey">1</span>
        <div className="ed-text">
          <div className="ed-time"><span>starts at</span> <b id="edTime">–:––</b> <a className="ed-src" id="edSrc" href="#" target="_blank" rel="noopener" hidden data-tip="Open the song at this moment">original ↗</a></div>
          <div className="ed-help" id="edHelp">Drag its mark to move it</div>
        </div>
        <div className="ed-actions">
          <div className="ed-fx" id="edFx" hidden>
            <button type="button" className="icon-btn sm ed-rev" id="revKey" aria-pressed="false" aria-label="Play this key backwards" data-tip="Play it backwards">
              <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12h-14"/><path d="M10 7l-5 5l5 5"/><path d="M4 5v14"/></svg><span>Reverse</span>
            </button>
            <button type="button" className="icon-btn sm ed-rev" id="ringKey" aria-pressed="false" aria-label="Let this key ring: the next hit won't cut it" data-tip="Let it ring · the next hit won't cut it">
              <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12c2-4 4-4 6 0s4 4 6 0s4-4 6 0"/></svg><span>Ring</span>
            </button>
          </div>
          <button type="button" className="icon-btn sm" id="resetKey" aria-label="Put this key back where it started" data-tip="Back to its original spot" hidden>
            <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14l-4 -4l4 -4"/><path d="M5 10h11a4 4 0 1 1 0 8h-1"/></svg>
          </button>
          <button type="button" className="icon-btn sm" id="nudgeDown" aria-label="Move key 0.1 seconds earlier" data-tip="0.1s earlier">
            <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6l6 6"/></svg>
          </button>
          <button type="button" className="icon-btn sm" id="nudgeUp" aria-label="Move key 0.1 seconds later" data-tip="0.1s later">
            <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6l-6 6"/></svg>
          </button>
          <button type="button" className="icon-btn sm key-rec" id="keyRecBtn" aria-pressed="false" aria-label="Hold to record into this key" data-tip="Hold to record into this key">
            <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5a3 3 0 0 1 6 0v5a3 3 0 0 1 -6 0z"/><path d="M5 10a7 7 0 0 0 14 0"/><path d="M8 21l8 0"/><path d="M12 17l0 4"/></svg>
          </button>
          <button type="button" className="btn btn-quiet btn-sm" id="captureBtn" data-tip="Move this key to where the video is paused">Use video spot</button>
        </div>
      </div>
      <KeyControls />
    </section>
  </>
}
