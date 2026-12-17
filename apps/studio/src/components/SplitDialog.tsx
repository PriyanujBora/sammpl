import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { workspace as useWorkspace, type SplitMode } from '../workspace'
import styles from './SplitDialog.module.css'

const explanation = {
  import: 'Import an audio file or record with your mic first.',
  full: 'Needs two free sound slots. Remove an added sound first.',
  ready: 'Separates sharp hits from sustained tones into two layers.'
}

export function SplitDialog() {
  const dialog = useRef<HTMLDialogElement>(null)
  const actions = useWorkspace(state => state.actions)
  const busy = useWorkspace(state => state.splitting)
  const [mode, setMode] = useState<SplitMode>('import')

  return <>
    <button className="split-open" id="splitOpen" type="button" aria-haspopup="dialog"
      data-tip="Separate percussive hits from sustained tones" disabled={busy}
      onClick={() => {
        setMode(actions?.splitMode() ?? 'import')
        dialog.current?.showModal()
      }}>
      <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h4c5 0 4-7 9-7h3m-3-3 3 3-3 3M8 12c5 0 4 7 9 7h3m-3-3 3 3-3 3"/></svg>
      {busy ? 'Splitting…' : 'Hits / Tones'}
    </button>
    {createPortal(
      <dialog ref={dialog} id="splitDialog" className={styles.dialog} aria-labelledby="splitTitle">
        <h2 id="splitTitle">Separate hits &amp; tones</h2>
        <p>Pull percussive attacks apart from sustained chords or vocals.</p>
        <div className={styles.demo}><b>Tones</b><span>Top row</span><b>Original sound</b><span>Middle rows</span><b>Hits</b><span>Bottom row</span></div>
        <p id="splitWhy">{explanation[mode]}</p>
        <form method="dialog">
          <button type="submit" className="btn btn-quiet">Close</button>
          <button type="button" className="btn btn-primary" id="splitGo" hidden={mode === 'full'}
            onClick={() => {
              dialog.current?.close()
              actions?.split()
            }}>{mode === 'import' ? 'Import audio' : 'Split sound'}</button>
        </form>
      </dialog>, document.body)}
  </>
}
