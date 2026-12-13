import { TrackHeaders } from './TrackHeaders'
import { FirstSteps } from './FirstSteps'

export function Tracks() {
  return <>
    <section className="sequence" aria-label="Tracks">
      <div className="transport">
        <div className="rec-group">
          <div className="take" id="takeBar" hidden>
            <button type="button" className="btn btn-quiet" id="takePlay">
              <svg className="ico ico-play" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M7 4.7v14.6a1 1 0 0 0 1.5.86l12-7.3a1 1 0 0 0 0-1.72l-12-7.3A1 1 0 0 0 7 4.7z"/></svg>
              <svg className="ico ico-stop" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/></svg>
              <span id="takePlayLabel">Play samppl</span>
              <span className="take-len" id="takeLen">0.0s</span>
            </button>
            <button type="button" className="btn btn-quiet take-layer" id="takeLayer" data-tip="Loop it and play on top">
              <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l-8 4l8 4l8 -4l-8 -4"/><path d="M4 12l8 4l8 -4"/><path d="M4 16l8 4l8 -4"/></svg>
              <span id="takeLayerLabel">Layer</span>
            </button>
            <button type="button" className="icon-btn sm" id="takeUndo" aria-label="Undo the last layer" data-tip="Undo the last layer" hidden>
              <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14l-4 -4l4 -4"/><path d="M5 10h11a4 4 0 1 1 0 8h-1"/></svg>
            </button>
            <button type="button" className="icon-btn sm" id="takeClear" aria-label="Clear samppl from the keys" data-tip="Clear from the keys (it stays in My samppls)">
              <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6l-12 12"/><path d="M6 6l12 12"/></svg>
            </button>
          </div>
          <button type="button" className="btn rec-btn" id="recBtn" aria-pressed="false" data-tip="Record a samppl · Enter">
            <span className="rec-dot" aria-hidden="true"></span><span id="recLabel">Record</span>
          </button>
        </div>
        <div className="clock-tools"><div className="opt metro" id="metroWrap">
            <div className="metro-pill" id="metroPill">
              <button type="button" className="metro-open" id="metroOpen" aria-expanded="false" aria-controls="metroPop" data-tip="Metronome">
                <span className="metro-dot" id="metroDot" aria-hidden="true"></span>
                <svg className="ico metro-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M5.5 20h13l-3.2-15a1 1 0 0 0-1-.75h-4.6a1 1 0 0 0-1 .75L5.5 20z"/><path d="M12 16l4.5-9.5"/><path d="M8.5 16h7"/></svg>
                <span className="vh">Metronome </span><span className="metro-bpm-txt" id="metroBpmTxt">100</span>
                <svg className="ico metro-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6l6 -6"/></svg>
              </button>
            </div>
            <div className="metro-pop" id="metroPop" hidden role="dialog" aria-label="Metronome">
              <div className="metro-head">
                <div className="metro-beats" id="metroBeats" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
                <button type="button" className="metro-tap" id="metroTap">Tap</button>
              </div>
              <div className="metro-row">
                <button type="button" className="icon-btn sm" id="metroDown" aria-label="Slower">
                  <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>
                </button>
                <div className="metro-readout">
                  <input type="text" inputMode="numeric" id="metroInput" className="metro-input" defaultValue="100" aria-label="Beats per minute" maxLength={3} />
                  <span className="metro-unit">BPM</span>
                </div>
                <button type="button" className="icon-btn sm" id="metroUp" aria-label="Faster">
                  <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
                </button>
              </div>
              <div className="metro-foot">
                <button type="button" className="metro-chip" id="metroAccent" aria-pressed="true">4/4 accent</button>
                <button type="button" className="metro-chip" id="metroVol">Medium</button>
                <button type="button" className="metro-chip metro-snap" id="metroSnap" aria-pressed="false">Snap to beat · off</button>
                <button type="button" className="metro-chip" id="metroMidi" aria-pressed="false" data-tip="Send your keys as notes, plus a tempo clock, to your music app (Chrome, Edge, Firefox)">MIDI out · off</button>
                <button type="button" className="metro-chip" id="metroLink" aria-pressed="false" data-tip="Ableton Link: share tempo and bar with Live, Bitwig, Traktor and Link apps on this computer (needs the samppl Link helper)">Link · off</button>
                <button type="button" className="metro-chip metro-swing" id="metroSwing" aria-pressed="false" data-tip="Push every second step late, like an MPC · keys - and =">Swing · off</button>
              </div>
              <button type="button" className="btn btn-primary metro-start" id="metroToggle" aria-pressed="false">
                <svg className="ico ico-play" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M7 4.7v14.6a1 1 0 0 0 1.5.86l12-7.3a1 1 0 0 0 0-1.72l-12-7.3A1 1 0 0 0 7 4.7z"/></svg>
                <svg className="ico ico-stop" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/></svg>
                <span id="metroToggleLabel">Start</span>
              </button>
            </div>
          </div>
          <div className="opt metro drums" id="drumWrap">
            <div className="metro-pill" id="drumPill">
              <button type="button" className="metro-open" id="drumOpen" aria-expanded="false" aria-controls="drumPop" data-tip="Drum loop">
                <span className="metro-dot" id="drumDot" aria-hidden="true"></span>
                <svg className="ico metro-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9c0-1.7 3.6-3 8-3s8 1.3 8 3s-3.6 3-8 3s-8-1.3-8-3z"/><path d="M4 9v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/><path d="M14.5 4.5l5-2.5"/><path d="M9.5 4.5l-5-2.5"/></svg>
                <span id="drumName">Drums</span>
                <svg className="ico metro-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6l6 -6"/></svg>
              </button>
            </div>
            <div className="metro-pop drum-pop" id="drumPop" hidden role="dialog" aria-label="Drum loop">
              <div className="drum-pats" id="drumPats" role="radiogroup" aria-label="Drum pattern">
                <button type="button" className="metro-chip" role="radio" aria-checked="false" data-pat="boombap">Boom-Bap</button>
                <button type="button" className="metro-chip" role="radio" aria-checked="true" data-pat="lofi">Lo-Fi</button>
                <button type="button" className="metro-chip" role="radio" aria-checked="false" data-pat="trap">Trap</button>
                <button type="button" className="metro-chip" role="radio" aria-checked="false" data-pat="house">House / UKG</button>
              </div>
              <label className="drum-vol"><span>Volume</span><input type="range" id="drumVol" min="0" max="100" step="1" defaultValue="80" aria-label="Drum volume" /></label>
              <div className="drum-note" id="drumNote">Locked to the BPM</div>
              <button type="button" className="btn btn-primary metro-start" id="drumToggle" aria-pressed="false">
                <svg className="ico ico-play" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M7 4.7v14.6a1 1 0 0 0 1.5.86l12-7.3a1 1 0 0 0 0-1.72l-12-7.3A1 1 0 0 0 7 4.7z"/></svg>
                <svg className="ico ico-stop" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/></svg>
                <span id="drumToggleLabel">Start</span>
              </button>
            </div>
          </div>
          <div className="opt metro shape" id="shapeWrap" hidden>
            <div className="metro-pill" id="shapePill">
              <button type="button" className="metro-open" id="shapeOpen" aria-expanded="false" aria-controls="shapePop" data-tip="Shape your sound · Colour, Era, Space">
                <span className="metro-dot" aria-hidden="true"></span>
                <svg className="ico metro-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12c1.5-5 3.5-5 5 0s3.5 5 5 0s3.5-5 5 0c.6 2 1.4 3 3 3"/></svg>
                <span id="shapeName">Shape</span>
                <svg className="ico metro-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6l6 -6"/></svg>
              </button>
            </div>
            <div className="metro-pop shape-pop" id="shapePop" hidden role="dialog" aria-label="Shape your sound">
              <label className="drum-vol"><span>Colour</span><input type="range" id="shapeColour" min="-100" max="100" step="1" defaultValue="0" aria-label="Colour: left is darker, right is thinner" /></label>
              <div className="shape-scale" aria-hidden="true"><span>darker</span><span>thinner</span></div>
              <div className="shape-eras" id="shapeEras" role="radiogroup" aria-label="Era">
                <button type="button" className="metro-chip" role="radio" aria-checked="true" data-era="">Clean</button>
                <button type="button" className="metro-chip" role="radio" aria-checked="false" data-era="sp" data-tip="12-bit at 26 kHz: gritty, punchy">SP-1200</button>
                <button type="button" className="metro-chip" role="radio" aria-checked="false" data-era="mpc" data-tip="12-bit at 40 kHz: warm, nearly clean">MPC60</button>
                <button type="button" className="metro-chip" role="radio" aria-checked="false" data-era="sk" data-tip="8-bit at 9.4 kHz: crunchy toy keyboard">SK-1</button>
                <button type="button" className="metro-chip" role="radio" aria-checked="false" data-era="vinyl" data-tip="Dust, crackle, a rolled-off top">Vinyl</button>
              </div>
              <label className="drum-vol"><span>Space</span><input type="range" id="shapeSpace" min="0" max="100" step="1" defaultValue="0" aria-label="Space: reverb amount" /></label>
              <div className="drum-note" id="shapeNote">On your own sounds</div>
              <button type="button" className="metro-chip shape-reset" id="shapeReset" hidden>Reset</button>
            </div>
          </div></div>
      </div>
      <div className="track-view">
        <div id="emptyTrack">
          <b>Track 1</b>
          <div><span>Press Record, then play the pads to make a beat.</span>
            <FirstSteps />
          </div>
        </div>
        <div className="track-tools" id="trackTools" hidden>
          <button type="button" id="makeLoop" data-tip="Repeat your recording on the beat and unlock arrangement and track export">Make loop</button>
          <button type="button" id="drawNote" aria-pressed="false">Draw</button>
          <button type="button" id="viewNotes" aria-pressed="false">Piano roll</button>
          <button type="button" id="arrange" aria-expanded="false">Arrange</button>
          <button type="button" id="stems" data-tip="Download a separate WAV for every track and a mix">Export tracks</button>
        </div>
        <div className="layers" id="layersPanel" role="group" aria-label="Track editor" hidden>
          <div className="ly-body">
            <div className="ly-list" id="lyList"></div>
            <div className="ly-roll" id="lyRoll"><TrackHeaders /></div>
            <div className="ly-foot">
              <span className="ly-hint" id="lyHint"></span>
              <button type="button" className="btn btn-quiet btn-sm ly-delete" id="lyDelete" hidden>
                <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7l16 0"/><path d="M10 11l0 6"/><path d="M14 11l0 6"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2 -2l1 -12"/><path d="M9 7v-3a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v3"/></svg>
                <span>Delete</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>
  </>
}
