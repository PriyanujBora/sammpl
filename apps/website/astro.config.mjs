import { defineConfig } from 'astro/config'

export default defineConfig({
  publicDir: '../../public',
  site: 'https://samppl.space',
  output: 'static',
  build: { format: 'file' },
  trailingSlash: 'never',
  compressHTML: false,
  outDir: '../../dist'
})
