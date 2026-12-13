import { BrandLetters } from './BrandLetters'

export function TopBar() {
  return <>

  <header className="topbar">
    <div className="brand"><span className="brand-pop" aria-hidden="true"><BrandLetters /></span><span className="vh">samppl</span></div>

    <div className="src-bar" id="srcBar" aria-label="Use your own sound">
        <span className="src-bar-btns">
          <button type="button" className="src-chip" id="barUpload"><svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2"/><path d="M7 9l5 -5l5 5"/><path d="M12 4l0 12"/></svg><span>Import</span></button>
          <button type="button" className="src-chip" id="barRecord" aria-label="Record or stop microphone" aria-pressed="false"><svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1 -6 0z"/><path d="M5 10a7 7 0 0 0 14 0"/><path d="M12 17v4"/><path d="M8 21h8"/></svg><span>Mic</span></button>
          <button type="button" className="src-chip" id="barSong" aria-label="YouTube and SoundCloud songs" aria-controls="omnibox" aria-expanded="false"><svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 10m-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0"/><path d="M21 21l-6 -6"/></svg><span>Songs</span></button>
          <button type="button" className="src-chip src-chip-resume" id="barResume" hidden><svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v16l13 -8z"/></svg><span>Continue</span></button>
        </span>
      </div>
    <form className="omnibox" id="omnibox" role="search" autoComplete="off">
      <svg className="ico omni-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 10m-7 0a7 7 0 1 0 14 0a7 7 0 1 0 -14 0"/><path d="M21 21l-6 -6"/></svg>
      <input id="omniInput" type="text" placeholder="Search a song, or paste a link" spellCheck="false" aria-label="Search a song, or paste a YouTube or SoundCloud link" />
      <kbd className="omni-kbd" aria-hidden="true">↵</kbd>
      <div className="omni-panel" id="omniPanel" hidden></div>
    </form>

    <div className="topbar-actions">
      <button type="button" className="btn btn-quiet daily-btn" id="dailyBtn" aria-label="Daily Samppl" aria-haspopup="dialog" data-tip="Today's sound and everyone's samppls">
        <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 10.941c2.333 -3.308 .167 -7.823 -1 -8.941c0 3.395 -2.235 5.299 -3.667 6.706c-1.43 1.408 -2.333 3.621 -2.333 5.588c0 3.704 3.134 6.706 7 6.706s7 -3.002 7 -6.706c0 -1.712 -1.232 -4.403 -2.333 -5.588c-2.084 3.353 -3.257 3.353 -4.667 2.235"/></svg>
        <span className="daily-label">Daily</span><span className="daily-num" id="dailyNum"></span>
        <span className="daily-dot" id="dailyDot" aria-hidden="true" hidden></span>
      </button>
      <button type="button" className="btn btn-quiet beats-btn" id="beatsBtn" aria-label="My samppls" aria-haspopup="dialog" data-tip="Your saved samppls">
        <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17a3 3 0 1 0 6 0a3 3 0 0 0 -6 0"/><path d="M13 17a3 3 0 1 0 6 0a3 3 0 0 0 -6 0"/><path d="M9 17v-13h10v13"/><path d="M9 8h10"/></svg>
        <span className="beats-label">My samppls</span>
        <span className="beats-count" id="beatsCount" hidden>0</span>
      </button>
      <button type="button" className="btn btn-quiet beats-btn" id="keysBtn" aria-label="My keys" aria-haspopup="dialog" data-tip="Your saved key layouts" hidden>
        <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 8a2 2 0 0 1 2 -2h16a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-16a2 2 0 0 1 -2 -2l0 -8"/><path d="M6 10l0 .01"/><path d="M10 10l0 .01"/><path d="M14 10l0 .01"/><path d="M18 10l0 .01"/><path d="M6 14l0 .01"/><path d="M18 14l0 .01"/><path d="M10 14l4 .01"/></svg>
        <span className="beats-label">My keys</span>
        <span className="beats-count" id="keysCount">0</span>
      </button>
      <button type="button" className="btn btn-primary" id="shareBtn" aria-label="Share">
        <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2"/><path d="M7 9l5 -5l5 5"/><path d="M12 4l0 12"/></svg>
        <span id="shareLabel">Share</span>
      </button>
      <button type="button" className="btn btn-quiet signin-btn" id="topSignIn" hidden data-tip="Save your samppls to your account">
        <svg className="g-logo" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
        <span id="topSignInLabel">Sign in<span className="signin-with"> with Google</span></span>
      </button>
      <button type="button" className="icon-btn" id="settingsBtn" aria-label="Menu" hidden aria-haspopup="menu" aria-expanded="false">
        <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 6m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M4 6l8 0"/><path d="M16 6l4 0"/><path d="M8 12m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M4 12l2 0"/><path d="M10 12l10 0"/><path d="M17 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M4 18l11 0"/><path d="M19 18l1 0"/></svg>
      <span className="avatar" id="settingsAvatar" aria-hidden="true"></span>
      </button>

      <div className="menu" id="userMenu" role="menu" hidden>
        <div className="menu-head" id="menuHead" hidden>
          <span className="avatar lg" id="menuAvatar" aria-hidden="true"></span>
          <div className="menu-who">
            <b id="menuName"></b>
            <span id="menuEmail"></span>
          </div>
        </div>
        <button type="button" role="menuitem" className="menu-item menu-cta" id="menuSignIn">
          <span>Sign in</span>
          <small>Keep your samppls on every device</small>
        </button>
        <button type="button" role="menuitem" className="menu-item" id="menuBeats">My samppls</button>
        <button type="button" role="menuitem" className="menu-item" id="menuWrapped" hidden>Your year in samppl</button>
        <button type="button" role="menuitem" className="menu-item" id="menuPro" hidden>Get samppl Pro</button>
        <button type="button" role="menuitem" className="menu-item" id="menuSignOut" hidden>Sign out</button>
      </div>
      <div className="menu share-menu" id="shareMenu" role="menu" aria-label="Share your samppl" hidden>
        <button type="button" role="menuitem" className="menu-item share-item" id="shareLinkItem">
          <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 15l6 -6"/><path d="M11 6l.46 -.54a5 5 0 0 1 7.07 7.07l-.53 .47"/><path d="M13 18l-.4 .53a5.07 5.07 0 0 1 -7.12 0a4.97 4.97 0 0 1 0 -7.07l.52 -.46"/></svg>
          <span className="share-txt"><span>Send a link</span><small>They hear it, then add their own layer</small></span>
        </button>
        <button type="button" role="menuitemcheckbox" className="menu-item share-item share-remix" id="shareRemixItem" aria-checked="true" hidden>
          <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 18a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M4 6a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M16 18a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M6 8l0 8"/><path d="M11 6h5a2 2 0 0 1 2 2v8"/><path d="M14 9l-3 -3l3 -3"/></svg>
          <span className="share-txt"><span>Let people remix it</span><small id="shareRemixSub">Your link invites them to play over it</small></span>
          <span className="share-switch" aria-hidden="true"></span>
        </button>
        <button type="button" role="menuitem" className="menu-item share-item" id="shareVideoItem">
          <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 10l4.55 -2.28a1 1 0 0 1 1.45 .9v6.76a1 1 0 0 1 -1.45 .9l-4.55 -2.28v-4z"/><path d="M3 8a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2z"/></svg>
          <span className="share-txt"><span>Make a video</span><small id="shareVideoSub">9:16 for TikTok, Reels and Stories</small></span>
        </button>
        <button type="button" role="menuitem" className="menu-item share-item" id="shareMidiItem">
          <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5a1 1 0 0 1 1 -1h14a1 1 0 0 1 1 1v14a1 1 0 0 1 -1 1h-14a1 1 0 0 1 -1 -1z"/><path d="M8 4v10"/><path d="M12 4v10"/><path d="M16 4v10"/><path d="M8 14v6"/><path d="M12 14v6"/><path d="M16 14v6"/></svg>
          <span className="share-txt"><span>Download MIDI</span><small>Every layer, for FL Studio, Ableton or Logic</small></span>
        </button>
        <button type="button" role="menuitem" className="menu-item share-item" id="shareKitItem" hidden>
          <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l8 4.5v9l-8 4.5l-8 -4.5v-9z"/><path d="M12 12l8 -4.5"/><path d="M12 12v9"/><path d="M12 12l-8 -4.5"/></svg>
          <span className="share-txt"><span>Download kit</span><small>Every key as a WAV, plus SFZ, Decent Sampler, Bitwig and SP-404 files</small></span>
        </button>
        <button type="button" role="menuitem" className="menu-item share-item" id="shareKeyItem" hidden>
          <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2"/><path d="M7 11l5 5l5 -5"/><path d="M12 4l0 12"/></svg>
          <span className="share-txt"><span>Download this key</span><small id="shareKeySub">As a 48 kHz / 24-bit WAV</small></span>
        </button>
        <button type="button" role="menuitem" className="menu-item share-item" id="shareFolderItem" hidden>
          <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-11a2 2 0 0 1 2 -2"/></svg>
          <span className="share-txt"><span>samppl folder</span><small id="shareFolderSub">Pick your DAW's sample folder once</small></span>
        </button>
      </div>
    </div>
  </header>
  </>
}
