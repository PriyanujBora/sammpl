import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { QueryClientProvider } from '@tanstack/react-query'
import { queries } from './api'
import { Studio } from './Studio'
import { startRuntime } from './runtime'
import '@samppl/ui/src/base.css'
import './controls.css'
import './studio.css'
import './components/workbench.css'

// The website requests this entry only when someone plays the recorded demo.
// Keep the player's mount points in the layout underneath the fixed landing page.
const demo = document.documentElement.dataset.site === 'landing'
const share = !demo && ('YTKEYS_SHARE' in window || location.hash.startsWith('#s='))
const root = demo ? document.body.appendChild(document.createElement('div')) :
  document.getElementById('studio-root')!
if (demo) {
  // Prevent the offscreen 36-key board and embedded players from widening
  // the mobile layout viewport or receiving tab focus behind the website.
  root.inert = true
  root.style.cssText = 'position:fixed;inset:0;overflow:hidden;contain:layout paint;pointer-events:none'
} else {
  root.style.display = 'contents'
}
if (share) {
  document.body.classList.add('gate-open')
  await import('@samppl/ui/src/landing.css')
}
const studio = createRoot(root)
flushSync(() => studio.render(
  <QueryClientProvider client={queries}>
    <Studio demo={demo} share={share} />
  </QueryClientProvider>
))
startRuntime()
