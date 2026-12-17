import { create } from 'zustand'
import type { Mix } from '@samppl/audio-engine/src/mixer'
import type { boundaries } from '@samppl/audio-engine/src/chops'

export type Page = 'Chop' | 'Effects' | 'Mixer' | 'Export'
export type Pad = { i: number; label: string; color: string; at: number; length: number; pitch: number }
export type TrackRow = { id: string; name: string; color: string; mute: boolean }
export type Desk = {
  source: string; local: boolean; ready: boolean; starter: boolean; selected: number; title: string
  pads: Pad[]; duration: number; peaks: Float32Array; candidates: Parameters<typeof boundaries>[4]
  undo: boolean; redo: boolean; playing: boolean; recording: boolean; hasBeat: boolean; looped: boolean
  bpm: number; detected: number; scaleKey: string; groove: string; beats: number; song: boolean
  mix: Mix; solo: string; tracks: TrackRow[]; fx: { c:number; e:string; s:number }
  needsConsent:boolean; performance:boolean; vibrate:boolean
  pitch: number; folderSupported: boolean; folderName: string
}
export type Bridge = {
  read(): Desk
  run(action:string, value?: unknown): void
  peak(id:string): number
  bounce(format: { target:string; bits:number; rate:number; from:number; to:number; fade:boolean }): Promise<void>
}
type Store = { bridge: Bridge | null; page: Page | null; revision:number; open(page:Page|null):void }
export const workbench = create<Store>(set => ({
  bridge:null, page:null, revision:0, open: page => set({page})
}))
export function refreshDesk() {
  workbench.setState(s => ({ revision: s.revision + 1 }))
}
