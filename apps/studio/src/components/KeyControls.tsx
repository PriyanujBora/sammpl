import { useState } from 'react'
import { workspace as useWorkspace } from '../workspace'

const knobs = [
  { name: 'Pitch', field: 'st', min: -12, step: 1, tone: 'pink', hint: 'Each step is one semitone. Higher notes play faster.' },
  { name: 'Length', field: 'len', min: 0.03, step: 0.01, tone: 'cyan', hint: 'Choose how much of the original sound to play.' },
  { name: 'Stretch', field: 'sx', min: 50, step: 1, tone: 'yellow', hint: 'Stretch changes duration without changing pitch.' }
] as const

export function KeyHeading() {
  const editor = useWorkspace(state => state.editor)
  const actions = useWorkspace(state => state.actions)
  return <div className="key-heading">
    <strong>Key editor</strong>
    <button type="button" id="hearKey" onClick={actions?.listen} disabled={!editor?.ready}>
      <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v16l13-8z" fill="currentColor" /></svg>Listen
    </button>
    <button type="button" id="resetShape" onClick={actions?.reset} hidden={!editor?.shape} disabled={!editor?.edited}>Reset edits</button>
  </div>
}

export function KeyControls() {
  const shape = useWorkspace(state => state.editor?.shape)
  const actions = useWorkspace(state => state.actions)
  const [hint, setHint] = useState<string>(knobs[2].hint)
  return <div className="key-knobs" id="keyKnobs" hidden={!shape}>
    {shape && knobs.map(knob => {
      const { name, field, step, min, tone } = knob
      const id = 'key' + name
      const max = field === 'len' ? shape.limit : field === 'sx' ? shape.maxStretch : 12
      const value = shape[field]
      const label = field === 'len' ? value.toFixed(2) + ' s' : field === 'sx' ? value + '%' : (value > 0 ? '+' : '') + value + ' st'
      const fill = Math.min(100, Math.max(0, (value - min) * 100 / (max - min || 1)))
      return <label key={field} onPointerEnter={() => setHint(knob.hint)}
        style={{ '--tone': 'var(--pop-' + tone + ')' } as React.CSSProperties}>
        {name}
        <input type="range" id={id} min={min} max={max} step={step} value={value}
          aria-valuetext={label} style={{ '--fill': fill + '%' } as React.CSSProperties}
          onFocus={() => setHint(knob.hint)}
          onChange={event => actions?.edit(field, event.currentTarget.valueAsNumber / (field === 'sx' ? 100 : 1))}
          onPointerUp={event => event.currentTarget.blur()}
          ref={input => {
            if (!input || !actions) return
            // Native change fires at the end of a drag. Persist only that edit.
            input.addEventListener('change', actions.commit)
            return () => input.removeEventListener('change', actions.commit)
          }} />
        <output htmlFor={id}>{label}</output>
      </label>
    })}
    <div id="shapeHint">{hint}</div>
  </div>
}
