export function AddSound() {
  return <>

  <div className="add-sheet" id="addSheet" hidden role="dialog" aria-modal="true" aria-labelledby="addSheetTitle">
    <div className="add-card">
      <div className="add-head">
        <div>
          <h2 id="addSheetTitle">Add this sound to your keys?</h2>
          <p className="add-sub" id="addSheetSub"></p>
        </div>
        <button type="button" className="icon-btn sm" id="addSheetClose" aria-label="Cancel">
          <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6l-12 12"/><path d="M6 6l12 12"/></svg>
        </button>
      </div>
      <div className="add-opts">
        <button type="button" className="add-opt" data-role="melody">
          <span className="add-ico add-ico-melody" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 17a3 3 0 1 0 6 0a3 3 0 0 0 -6 0"/><path d="M13 17a3 3 0 1 0 6 0a3 3 0 0 0 -6 0"/><path d="M9 17v-13h10v13"/><path d="M9 8h10"/></svg></span>
          <span className="add-txt"><b>Melody</b><small>top row</small></span>
        </button>
        <button type="button" className="add-opt" data-role="drums">
          <span className="add-ico add-ico-drums" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 5m-8 0a8 3 0 1 0 16 0a8 3 0 1 0 -16 0"/><path d="M4 5v6c0 1.66 3.58 3 8 3s8 -1.34 8 -3v-6"/><path d="M8 13.5v3.5"/><path d="M16 13.5v3.5"/><path d="M12 14v4"/></svg></span>
          <span className="add-txt"><b>Drums</b><small>bottom row</small></span>
        </button>
        <button type="button" className="add-opt" data-role="mix">
          <span className="add-ico add-ico-mix" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 6a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z"/><path d="M12 4v16"/><path d="M4 12h8"/><path d="M12 12h8"/></svg></span>
          <span className="add-txt"><b>Half and half</b><small>every other key</small></span>
        </button>
      </div>
      <p className="add-note" id="addSheetNote" hidden>You already have 2 extra sounds — remove one in the key map, or start fresh.</p>
      <button type="button" className="add-opt add-opt-replace" data-role="replace">
        <span className="add-txt"><b>Start fresh</b><small>only this sound</small></span>
      </button>
    </div>
  </div>
  </>
}
