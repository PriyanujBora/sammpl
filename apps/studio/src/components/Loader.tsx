export function Loader() {
  return <>

  <div className="app-loader" id="appLoader" role="status" aria-live="polite">
    <span className="vh">Loading samppl</span>
    <div className="loader-stage">
      <div className="loader-logo" aria-hidden="true">
        <span className="brand-pop loader-logo-ghost"><i>s</i><i>a</i><i>m</i><i>p</i><i>p</i><i>l</i></span>
        <span className="brand-pop loader-logo-fill" id="loaderFill"><i>s</i><i>a</i><i>m</i><i>p</i><i>p</i><i>l</i></span>
      </div>
      <p className="loader-caption" id="loaderCaption">Chopping the song into tiny moments…</p>
    </div>
  </div>
  </>
}
