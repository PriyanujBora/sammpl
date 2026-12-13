import { workspace as useWorkspace } from '../workspace'

const colors = ['pink', 'orange', 'yellow', 'green', 'cyan', 'peach']

export function PadBoard() {
  const board = useWorkspace(state => state.board)
  return <div className="board" id="board">
    {board?.rows.map((row, r) =>
      <div className={'board-row row-' + r} key={board.revision + '-' + r}>
        {row.map(({ i, ch, color, warming, source }, col) =>
          <button key={i} type="button" data-pad={i} aria-label={'Key ' + ch.toUpperCase()}
            className={'pad' + (source ? ' has-src' : '') + (warming ? ' is-warming' : '')}
            style={{
              '--c': color, '--src': source ?? undefined,
              '--wd': (col / Math.max(1, row.length - 1) * 0.42 + r * 0.07).toFixed(3) + 's',
              '--md': (-((i * 0.37) % 1)).toFixed(2) + 's',
              '--wake': 'var(--pop-' + colors[(col + r) % colors.length] + ')'
            } as React.CSSProperties}
            ref={el => {
              if (el) board.refs[i] = {
                el, pos: el.querySelector('.pad-pos i')!,
                name: el.querySelector('.pad-name')!, fx: el.querySelector('.pad-fx')!
              }
            }}
            onPointerDown={board.handlers.down} onPointerUp={board.handlers.up}
            onPointerCancel={board.handlers.cancel} onContextMenu={event => event.preventDefault()}>
            <span className="pad-key">{ch.toUpperCase()}</span>
            <span className="pad-pos"><i /></span>
            <span className="pad-meter"><i /><i /><i /><i /></span>
            <span className="pad-name" />
            <span className="pad-fx" aria-hidden="true" />
          </button>
        )}
      </div>
    )}
  </div>
}
