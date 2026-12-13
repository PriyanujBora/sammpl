import { workspace as useWorkspace } from '../workspace'

export function WorkspaceNav() {
  const view = useWorkspace(state => state.view)
  const select = useWorkspace(state => state.selectView)
  return <nav className="studio-views" aria-label="Workspace">
    {(['sound', 'edit', 'tracks'] as const).map(tab =>
      <button key={tab} type="button" data-view={tab} aria-pressed={tab === view} onClick={() => select(tab)}>
        {tab === 'edit' ? <>Edit key <b id="editLabel" /></> : tab === 'sound' ? 'Sound' : 'Tracks'}
      </button>
    )}
  </nav>
}
