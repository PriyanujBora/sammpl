import { BrandLetters } from './BrandLetters'

export function ShareGate() {
  return <>
  <div className="gate is-share" id="gate">
    <div className="landing">
      <div className="l-backdrop-grid" aria-hidden="true"></div>

      <div className="l-nav-wrap" id="lNavWrap">
        <nav className="l-nav">
          <a className="brand" href="/" aria-label="samppl">
            <span className="brand-pop" aria-hidden="true"><BrandLetters /></span>
          </a>

          <div className="l-nav-actions">
            <button type="button" className="l-btn-signin" id="landingSignIn" hidden>Sign in</button>
            <button type="button" className="l-btn-nav js-start">Open app <span className="arrow" aria-hidden="true">→</span></button>
          </div>
        </nav>
      </div>


      <section className="l-hero">
        <div className="hero-floats" id="heroFloats" aria-label="Songs to try"></div>
        <div className="l-hero-copy">
          <p className="l-eyebrow" id="gateEyebrow">Works with YouTube &amp; SoundCloud</p>
          <h1 className="gate-title" id="gateTitle">Turn any song into <span className="hero-rot"><span className="hero-word is-logo" id="heroWord"><span className="brand-pop" aria-hidden="true"><BrandLetters /></span><span className="vh">samppl</span></span></span></h1>
          <p className="gate-sub" id="gateSub">Every key on your keyboard plays a different moment of any song on YouTube or SoundCloud. Hit a few in rhythm and you’ve made a beat.</p>
          <div className="l-cta">
            <div className="l-cta-row">
              <button id="gateBtn" type="button" className="btn-vermilion">
                <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" stroke="none" d="M7 4.7v14.6a1 1 0 0 0 1.5.86l12-7.3a1 1 0 0 0 0-1.72l-12-7.3A1 1 0 0 0 7 4.7z"/></svg>
                <span id="gateBtnLabel">Start playing</span>
              </button>
            </div>
            <span className="l-cta-note" id="gateNote"></span>
          </div>
          <noscript><p className="l-cta-note">samppl needs JavaScript to run.</p></noscript>
        </div>

      </section>
    </div>
  </div>
  </>
}
