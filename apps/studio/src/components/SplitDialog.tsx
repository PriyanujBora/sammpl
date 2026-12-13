import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { workspace as useWorkspace, type SplitMode } from '../workspace'
import styles from './SplitDialog.module.css'

const explanation = {
  import: 'Import a recording or use the mic to try this. The starter kit already has separate instruments.',
  full: 'Split needs two free sound slots. Remove the extra sounds first. Your original stays on the middle rows.',
  ready: 'Uses both extra sound slots. Separation is approximate, so some sounds may overlap.'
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
      {busy ? 'Splitting…' : 'Split'}
    </button>
    {createPortal(
      <dialog ref={dialog} id="splitDialog" className={styles.dialog} aria-labelledby="splitTitle">
        <h2 id="splitTitle">Split hits from tones</h2>
        <p>Separate the sharp attacks from the sustained sounds. Try the two parts together on your pads.</p>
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
