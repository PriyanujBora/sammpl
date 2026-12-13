const features = {
  daily: () => import('./features/daily'),
  layers: () => import('./features/layers'),
  link: () => import('./features/link'),
  story: () => import('./features/story'),
  wrapped: () => import('./features/wrapped'),
  groove: () => import('@samppl/audio-engine/src/groove'),
  starter: () => import('@samppl/audio-engine/src/starter'),
  midi: () => import('@samppl/audio-engine/src/midi'),
  midiout: () => import('@samppl/audio-engine/src/midiout'),
  fx: () => import('@samppl/audio-engine/src/fx'),
  export: () => import('@samppl/audio-engine/src/export'),
  song: () => import('@samppl/audio-engine/src/song'),
  split: () => import('@samppl/audio-engine/src/split')
}

export function loadMod(name: keyof typeof features) {
  return features[name]()
}
