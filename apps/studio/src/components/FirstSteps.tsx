import { workspace as useWorkspace } from '../workspace'

export function FirstSteps() {
  const start = useWorkspace(state => state.startStep)
  return <div id="firstSteps" role="group" aria-label="Place a note in a one-bar loop">
    {Array.from({ length: 16 }, (_, step) =>
      <button type="button" key={step} className="first-step" aria-label={'Start on step ' + (step + 1)}
        onClick={() => start(step)}>{step % 4 === 0 ? 1 + step / 4 : ''}</button>
    )}
  </div>
}
