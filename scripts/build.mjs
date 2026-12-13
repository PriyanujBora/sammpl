import { build as buildStudio } from 'vite'
import { build as buildSite } from 'astro'
import { cp, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

await buildStudio({ root: resolve('apps/studio') })
const output = 'apps/studio/dist'
const manifest = JSON.parse(await readFile(output + '/.vite/manifest.json', 'utf8'))
// The website loads this entry only when someone requests the recorded demo.
const studio = manifest['index.html']
process.env.STUDIO_ENTRY = '/' + studio.file
process.env.STUDIO_STYLE = '/' + studio.css[0]
await buildSite({ root: resolve('apps/website') })
await cp(output + '/studio', 'dist/studio', { recursive: true })
await cp(output + '/index.html', 'dist/studio/index.html')
