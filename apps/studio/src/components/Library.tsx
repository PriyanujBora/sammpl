export function Library() {
  return <>

  <div className="sheet-backdrop" id="beatsSheet" hidden>
    <aside className="sheet" role="dialog" aria-modal="true" aria-labelledby="beatsTitle">
      <div className="sheet-head">
        <div>
          <h2 id="beatsTitle">My samppls</h2>
          <p className="sheet-sub" id="beatsSub">Saved in this browser</p>
        </div>
        <button type="button" className="icon-btn sm" id="beatsClose" aria-label="Close My samppls">
          <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6l-12 12"/><path d="M6 6l12 12"/></svg>
        </button>
      </div>

      <ul className="beat-list" id="beatList"></ul>

      <div className="beats-empty" id="beatsEmpty" hidden>
        <div className="empty-keys" aria-hidden="true"><span></span><span className="on"></span><span></span></div>
        <h3 id="emptyTitle">No samppls yet</h3>
        <p id="emptyText">Press <b>Record</b>, play a few keys, then press <b>Stop</b>. Your samppl shows up here.</p>
        <button type="button" className="btn btn-primary" id="beatsStart">Record one now</button>
      </div>

      <div className="sheet-foot" id="beatsFoot">
        <span id="beatsFootText">Samppls live in this browser. Clearing your browsing data removes them.</span>
        <button type="button" className="btn btn-quiet btn-sm" id="beatsSignIn" hidden>Sign in</button>
      </div>
    </aside>
  </div>
  </>
}
