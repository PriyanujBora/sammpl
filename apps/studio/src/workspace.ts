import { create } from 'zustand'
import { flushSync } from 'react-dom'
import type { PointerEventHandler } from 'react'

type View = 'sound' | 'edit' | 'tracks'
export type Track = {
  id: number; color: string; muted: boolean; live: boolean; selected: boolean
  name: string; count: number; keys: string[]; pattern: string | null; next: string
}
type Timeline = { tracks: Track[]; drums: { name: string | null; muted: boolean } | null; touch: boolean }
type Pad = { i: number; ch: string; color: string; warming: boolean; source: string | null }
type Handlers = Record<'down' | 'up' | 'cancel', PointerEventHandler<HTMLButtonElement>>
type PadRefs = Record<number, { el: HTMLButtonElement; pos: HTMLElement; name: HTMLElement; fx: HTMLElement }>
type Board = { rows: Pad[][]; handlers: Handlers; refs: PadRefs; revision: number }
export type SplitMode = 'import' | 'full' | 'ready'
type Shape = { st: number; len: number; sx: number; limit: number; maxStretch: number }
type Actions = {
  listen(): void
  reset(): void
  edit(field: 'len' | 'sx' | 'st', value: number): void
  commit(): void
  splitMode(): SplitMode
  split(): void
}
type Workspace = {
  actions: Actions | null
  splitting: boolean
  editor: { ready: boolean; edited: boolean; shape: Shape | null } | null
  view: View
  selectView: (view: View) => void
  startStep: (step: number) => void
  timeline: Timeline | null
  board: Board | null
}

export const workspace = create<Workspace>(() => ({
  actions: null, editor: null, splitting: false,
  view: 'sound', selectView: () => {}, startStep: () => {}, timeline: null, board: null
}))

// The roll measures its rows immediately and playback paints pad meters via
// refs. Commit structural changes before returning control to those routines.
export function publishTracks(timeline: Timeline | null) {
  flushSync(() => workspace.setState({ timeline }))
}
export function publishPads(rows: Pad[][], handlers: Handlers) {
  const refs: PadRefs = {}
  const revision = (workspace.getState().board?.revision ?? 0) + 1
  flushSync(() => workspace.setState({ board: { rows, handlers, refs, revision } }))
  return refs
}
