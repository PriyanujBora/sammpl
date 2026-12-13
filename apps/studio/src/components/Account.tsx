export function Account() {
  return <>

  <div className="modal-backdrop auth-backdrop" id="authModal" hidden>
    <div className="modal auth-modal" role="dialog" aria-modal="true" aria-labelledby="authTitle">

      <div className="auth-step" id="authStepStart">
        <div className="modal-head">
          <h2 id="authTitle">Keep your samppls</h2>
          <button type="button" className="icon-btn sm js-auth-close" aria-label="Close">
            <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6l-12 12"/><path d="M6 6l12 12"/></svg>
          </button>
        </div>
        <p className="auth-lede">Sign in to save your samppls to your account and open them on any device. Everything still works without it.</p>
        <button type="button" className="btn btn-primary btn-block" id="authGoogle">
          <svg className="g-logo" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
          Continue with Google
        </button>
        <div className="or" id="authOr" aria-hidden="true"><span>or</span></div>
        <form className="auth-email" id="authEmailForm" noValidate>
          <input type="email" id="authEmail" placeholder="you@example.com" autoComplete="email" aria-label="Email address" spellCheck="false" />
          <button type="submit" className="btn btn-quiet btn-block" id="authEmailBtn">Email me a sign-in link</button>
        </form>
        <p className="auth-fine">No password. Your email is only used to sign you in.</p>
      </div>

      <div className="auth-step" id="authStepSent" hidden>
        <div className="modal-head">
          <h2>Check your inbox</h2>
          <button type="button" className="icon-btn sm js-auth-close" aria-label="Close">
            <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6l-12 12"/><path d="M6 6l12 12"/></svg>
          </button>
        </div>
        <p className="auth-lede">We sent a sign-in link to <b id="authSentTo"></b>. Open it on this device to finish. You can close this window.</p>
        <button type="button" className="btn btn-quiet" id="authBack">Use a different email</button>
      </div>

      <div className="auth-step" id="authStepName" hidden>
        <div className="modal-head">
          <h2>What should we call you?</h2>
        </div>
        <p className="auth-lede">This name goes on the samppls you share. You can't use spaces.</p>
        <form id="nameForm" noValidate>
          <label className="name-field">
            <span aria-hidden="true">@</span>
            <input id="nameInput" maxLength={20} autoComplete="username" spellCheck="false" aria-label="Username" aria-describedby="nameHint" />
          </label>
          <p className="name-hint" id="nameHint">3–20 letters, numbers or _</p>
          <button type="submit" className="btn btn-primary btn-block" id="nameSave">Continue</button>
        </form>
        <button type="button" className="link-btn" id="nameSignOut">Sign out instead</button>
      </div>

    </div>
  </div>
  </>
}
