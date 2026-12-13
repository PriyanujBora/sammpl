export function Story() {
  return <>
  <div className="story" id="story" role="dialog" aria-modal="true" aria-label="Story Mode" hidden>
    <div className="story-stage-wrap"><canvas className="story-stage" id="storyCanvas" aria-label="Your keys, in 9:16"></canvas></div>
    <div className="story-side">
      <div className="story-title">Story Mode</div>
      <p className="story-help" id="storyHelp">Play your keys. They light up here too.</p>
      <label className="story-ba" id="storyBAWrap" hidden><input type="checkbox" id="storyBA" /> Start with the original <span className="story-ba-sub">before / after</span></label>
      <button type="button" className="btn btn-primary story-rec" id="storyRec">
        <span className="rec-dot" aria-hidden="true"></span><span id="storyRecLabel">Record video</span>
      </button>
      <div className="story-done" id="storyDone" hidden>
        <button type="button" className="btn btn-primary" id="storySave">Save video</button>
        <button type="button" className="btn btn-quiet" id="storyShare" hidden>Share</button>
      </div>
      <button type="button" className="btn btn-quiet story-close" id="storyClose">Close</button>
    </div>
  </div>
  </>
}
