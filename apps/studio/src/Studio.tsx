import { Loader } from './components/Loader'
import { TopBar } from './components/TopBar'
import { SourcePanel } from './components/SourcePanel'
import { KeyEditor } from './components/KeyEditor'
import { Tracks } from './components/Tracks'
import { Deck } from './components/Deck'
import { Tools } from './components/Tools'
import { AddSound } from './components/AddSound'
import { Library } from './components/Library'
import { Account } from './components/Account'
import { Voices } from './components/Voices'
import { Story } from './components/Story'
import { ShareGate } from './components/ShareGate'
import { WorkspaceNav } from './components/WorkspaceNav'

export function Studio({ share, demo }: { share: boolean; demo: boolean }) {
  return <>
    {share && <ShareGate />}
    {!demo && <Loader />}
    <TopBar />
    <main className="stage">
      <WorkspaceNav />
      <SourcePanel />
      <KeyEditor />
      <Tracks />
      <Deck />
    </main>
    <Tools />
    <AddSound />
    <Library />
    <Account />
    <Voices />
    <Story />
  </>
}
