import { PadBoard } from './PadBoard'
import { Workbench } from './Workbench'

export function Deck() {
  return <>
    <section className="deck" aria-label="Keys">
      <div className="deck-bar">
        <div className="deck-opts">
          <div className="opt opt-adv">
            <span className="opt-label" id="lenLabel">Pad length</span>
            <div className="seg" id="lengthSeg" role="radiogroup" aria-labelledby="lenLabel">
              <button type="button" role="radio" aria-checked="true" data-len="0" data-tip="Plays for as long as you hold the key">Hold</button>
              <button type="button" role="radio" aria-checked="false" data-len="0.25" data-tip="Every hit plays ¼ second">¼s</button>
              <button type="button" role="radio" aria-checked="false" data-len="0.5" data-tip="Every hit plays ½ second">½s</button>
              <button type="button" role="radio" aria-checked="false" data-len="1" data-tip="Every hit plays 1 second">1s</button>
              <button type="button" role="radio" aria-checked="false" data-len="2" data-tip="Every hit plays 2 seconds">2s</button>
            </div>
          </div>
          <div className="opt opt-adv">
            <span className="opt-label" id="layoutLabel">Keys</span>
            <div className="seg" id="layoutSeg" role="radiogroup" aria-labelledby="layoutLabel">
              <button type="button" role="radio" aria-checked="false" data-layout="16" data-tip="A 4×4 pad grid">16</button>
              <button type="button" role="radio" aria-checked="true" data-layout="36" data-tip="Every letter and number">36</button>
            </div>
          </div>
        </div>

        <Workbench />
        <div className="pad-tools"><span className="tl-actions">
          <button type="button" className="tl-reset" id="resetAll" hidden data-tip="Put every key back where it started">
            <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14l-4 -4l4 -4"/><path d="M5 10h11a4 4 0 1 1 0 8h-1"/></svg>
            Reset all
          </button>
          </span><button type="button" className="btn btn-quiet adv" id="shuffleBtn" aria-label="Shuffle" data-tip="Move every key to a new spot in the song">
            <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 4l3 3l-3 3"/><path d="M18 20l3 -3l-3 -3"/><path d="M3 7h3a5 5 0 0 1 5 5a5 5 0 0 0 5 5h5"/><path d="M21 7h-5a4.978 4.978 0 0 0 -3 1m-4 8a4.984 4.984 0 0 1 -3 1h-3"/></svg>
            <span>Shuffle</span>
          </button>
          <button type="button" className="btn btn-quiet adv" id="saveKeys" aria-label="Save keys" data-tip="Save every key's spot to My keys">
            <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 7v14l-6 -4l-6 4v-14a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4z"/></svg>
            <span>Save keys</span>
          </button>
          <button type="button" className="btn btn-quiet skip-btn" id="skipBtn" hidden data-tip="Keep the last 30 seconds you played as a samppl">
            <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14l-4 -4l4 -4"/><path d="M5 10h11a4 4 0 1 1 0 8h-1"/></svg>
            <span>Save last 30s</span>
          </button>
          </div>
      </div>

      <div className="board-wrap">
        <PadBoard />
        <div className="keys-status" id="keysStatus" aria-live="polite"></div>
        <div className="hint" id="hint" aria-hidden="true">Hold any key to play it · <kbd>Space</kbd> stops everything</div>
        <button type="button" className="focus-shield" id="focusShield" hidden>
          <span className="shield-title">Click here to keep playing</span>
          <span className="shield-sub">Your keys went to the video player</span>
        </button>
      </div>
      <input type="file" id="fileInput" accept="audio/*,video/*,.mp3,.wav,.m4a,.aac,.ogg,.oga,.opus,.flac,.webm,.mp4" hidden />
    </section>
  </>
}
