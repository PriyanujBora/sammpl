// Run against a local Wrangler with migrated local D1, using installed Chrome.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { encodeWav } from '../packages/audio-engine/src/pcm.ts'

const origin = 'http://127.0.0.1:8123'
const browser = await chromium.launch({ channel: 'chrome', headless: true,
  args: ['--mute-audio', '--disable-gpu', '--in-process-gpu'] })
const failures = []
async function open(width, path) {
  const phone = width < 600
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 850 }, isMobile: phone, hasTouch: phone })
  page.setDefaultTimeout(9000)
  page.on('pageerror', e => { failures.push(e.stack); console.error(e) })
  page.on('response', res => {
    if (res.url().startsWith(origin) && res.status() >= 400) failures.push(res.status() + ' ' + res.url())
  })
  // Isolate third-party availability. Use the real engine and replay scheduler
  // against a deterministic player with a known duration.
  await page.route('**/*', route => route.request().url().startsWith(origin) ?
    route.continue() : route.abort())
  await page.addInitScript(() => {
    window.YT = { Player: class {
      constructor(id, options) {
        this.id = options.videoId
        this.time = 0
        setTimeout(() => options.events.onReady(), 10)
      }
      getPlayerState() { return 2 }
      getVideoData() { return { video_id: this.id } }
      getDuration() { return 185 }
      getCurrentTime() { return this.time }
      getVideoLoadedFraction() { return 1 }
      seekTo(t) { this.time = t }
      getVolume() { return 100 }
      playVideo() {}
      pauseVideo() {}
      stopVideo() {}
      mute() {}
      unMute() {}
      setVolume() {}
      setPlaybackRate() {}
      loadVideoById({ videoId }) { this.id = videoId }
      cueVideoById({ videoId }) { this.id = videoId }
    }}
    function Widget() {
      let position = 0
      return {
        bind(event, callback) { if (event === 'ready') setTimeout(callback, 10) },
        load(url, options) { setTimeout(options.callback, 10) },
        getCurrentSound(callback) { callback({ duration: 185000, title: 'Test song' }) },
        getPosition(callback) { callback(position) },
        seekTo(ms) { position = ms },
        play() { position += 100 },
        pause() {},
        setVolume() {}
      }
    }
    Widget.Events = { READY: 'ready', PLAY_PROGRESS: 'progress', PAUSE: 'pause', FINISH: 'finish', ERROR: 'error' }
    window.SC = { Widget }
  })
  await page.goto(origin + path, { waitUntil: 'domcontentloaded' })
  return page
}

async function landing(width) {
  const p = await open(width, '/?site=landing')
  await p.waitForSelector('.hb-logo .brand-pop', { state: 'attached' })
  assert.equal(await p.locator('.demo-key').count(), 36)
  assert.equal(await p.locator('.seq-step').count(), 12)
  assert.equal(await p.locator('.l-fw-char').count(), 6)
  assert.equal(await p.locator('.stage').count(), 0)
  assert.equal(await p.evaluate(() => performance.getEntriesByType('resource').some(e => e.name.includes('/studio/'))), false)
  assert.equal(await p.evaluate(() => document.querySelector('#gate').scrollWidth <= innerWidth), true)
  assert.match(await p.locator('.hf-card').first().getAttribute('href'), /site=app#song=/)
  const original = await p.locator('.hf-card').first().evaluate(card => {
    document.dispatchEvent(new CustomEvent('samppl:cardcharged', { detail: { card } }))
    return card.href
  })
  await p.waitForFunction(href => document.querySelector('.hf-card').href !== href, original)
  await p.locator('.l-nav .brand').hover()
  await p.waitForSelector('.brand.is-pop')
  await p.keyboard.down('q')
  assert.ok(await p.locator('.demo-key').nth(10).evaluate(k => k.classList.contains('is-on')))
  await p.keyboard.up('q')
  await p.locator('.demo-key').nth(10).click()
  await p.locator('#bentoSongs li').nth(1).click()
  await p.waitForSelector('#bentoSongs li:nth-child(2).is-active')
  await p.locator('#holdKeyBtn').hover()
  await p.mouse.down()
  await p.waitForSelector('#holdKeyBtn.is-held')
  await p.mouse.up()
  await p.waitForSelector('#holdKeyBtn:not(.is-held)')
  const pins = () => p.locator('.shuffle-pin').evaluateAll(nodes => nodes.map(n => n.style.left))
  const initial = await pins()
  await p.click('#shuffleDemoBtn')
  assert.notDeepEqual(await pins(), initial)
  await p.locator('.seq-step').first().click()
  assert.equal(await p.locator('.seq-step').first().getAttribute('aria-pressed'), 'false')
  await p.locator('#footerWordmark').hover({ force: true })
  await p.waitForSelector('.l-fw-char.is-near')
  await p.locator('#footerWordmark').click({ force: true })
  await p.waitForSelector('#lNavWrap.is-scrolled')
  await p.click('.l-nav .brand')
  await p.waitForFunction(() => document.querySelector('#gate').scrollTop === 0)
  const boardWidth = await p.locator('#demoBoard').evaluate(board => board.clientWidth)
  await p.click('#hearLink')
  await p.waitForSelector('#demoPlay.is-playing')
  assert.equal(await p.locator('#demoBoard').evaluate(board => board.clientWidth), boardWidth)
  assert.equal(await p.evaluate(() => window.app.state.videoId), '5yBBaK1vGh4')
  await p.click('#demoPlay')
  await p.waitForFunction(() => document.querySelector('#demoPlayLabel').textContent === 'Play again')
  await p.click('#gateBtn')
  await p.waitForSelector('.board .pad')
  assert.equal(new URL(p.url()).searchParams.get('site'), 'app')
  await p.close()
  console.log('Landing and demo passed', width)
}

async function unavailableSong() {
  const p = await open(390, '/?site=landing')
  await p.waitForSelector('.demo-key')
  await p.evaluate(() => {
    delete window.YT
    localStorage.setItem('ytkeys_state_v2', 'existing')
  })
  const before = await p.locator('#demoBoard').evaluate(el => el.clientWidth)
  await p.click('#demoPlay')
  await p.waitForSelector('#demoPlay.is-playing')
  assert.equal(await p.textContent('#demoSongTitle'), 'Lo-fi keys')
  assert.equal(await p.locator('#demoBoard').evaluate(el => el.clientWidth), before)
  assert.equal(await p.evaluate(() => app.audio.state.ctx.state), 'running')
  await p.waitForSelector('.demo-key.is-on')
  await p.click('#demoPlay')
  await p.waitForFunction(() => !app.replay.on)
  await p.click('#demoPlay')
  await p.waitForFunction(() => app.replay.on)
  assert.equal(await p.evaluate(() => localStorage.getItem('ytkeys_state_v2')), 'existing')
  await p.close()
  console.log('Blocked player fallback and isolation passed')
}

async function pianoFile() {
  const samples = Float32Array.from({ length: 48000 * 4 }, (_, i) =>
    Math.sin(i * .0576) * .28 + Math.sin(i * .265) * Math.exp(-(i % 18000) / 800) * .55)
  const buffer = Buffer.from(await encodeWav(samples, 48000).arrayBuffer())
  return { name: 'Piano loop.wav', mimeType: 'audio/wav', buffer }
}

async function studio(width) {
  const p = await open(width, '/?site=app')
  await p.waitForFunction(() => window.app?.state.take?.events.length === 12 && !document.body.classList.contains('is-app-loading'))
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const tab = async name => {
    if (await p.locator('.studio-views').isVisible()) await p.click('[data-view=' + name + ']')
    else if (name === 'tracks' && !(await p.evaluate(() => document.body.classList.contains('tracks-open')))) {
      await p.click('#tracksToggle')
    }
  }
  await tab('tracks')
  await p.waitForSelector('.track-header')
  assert.equal(await p.locator('.track-header').count(), 3)
  await p.click('#takePlay')
  await p.waitForFunction(() => app.replay.on)
  await p.click('#takePlay')
  await p.locator('[data-act=mute]').first().click()
  assert.deepEqual(await p.evaluate(() => app.state.take.muted), [1])
  await p.locator('[data-act=mute]').first().click()
  await p.click('#viewNotes')
  await p.waitForSelector('.roll-key')
  await p.click('#viewNotes')
  await p.waitForSelector('.track-header')
  await tab('edit')
  await p.click('#keyStretch')
  await p.click('#revKey')
  assert.ok(await p.evaluate(() => app.state.keyFx[app.state.selected].sx > 1))
  await p.click('#resetShape')
  assert.equal(await p.inputValue('#keyStretch'), '100')
  await p.locator('#keyPitch').focus()
  await p.keyboard.press('ArrowRight')
  assert.equal(await p.inputValue('#keyPitch'), '1')
  await p.click('#resetShape')
  await p.click('#beatsBtn')
  await p.click('#beatsClose')
  await tab('sound')
  await p.click('#splitOpen')
  assert.equal(await p.textContent('#splitGo'), 'Import audio')
  await p.keyboard.press('Escape')
  await p.setInputFiles('#fileInput', await pianoFile())
  await p.waitForFunction(() => Math.abs(app.state.duration - 4) < .1)
  await p.click('#splitOpen')
  await p.click('#splitGo')
  await p.waitForFunction(() => app.extras.list.length === 2)
  await tab('tracks')
  await p.click('.first-step')
  await p.waitForFunction(() => app.state.take?.events.length === 1)
  await p.click('#takeLayer')
  await p.click('[data-pad="10"]')
  await p.click('#takeLayer')
  await p.waitForFunction(() => app.state.take.events.length >= 2)
  await p.click('#barSong')
  await p.waitForSelector('.omni-crate')
  await p.locator('.omni-crate').nth(1).click()
  await p.waitForFunction(() => app.state.videoId === 'au:5a3e7e000002' && app.state.duration > 30)
  await p.close()
  console.log('Studio, import, split and crate switch passed', width)
}

async function routes() {
  const p = await open(1280, '/')
  for (const slug of ['online-sampler', 'how-to-sample-a-song', 'how-to-chop-samples', 'privacy']) {
    const res = await p.request.get(origin + '/' + slug)
    assert.equal(res.status(), 200)
    assert.match(await res.text(), /<h1/)
  }
  await p.close()
  console.log('Static routes passed')
}

async function embeddedSong(song) {
  const p = await open(1366, '/')
  const data = { v: 2, id: song, t: 'Demo', n: 36, l: 0, p: Array.from({ length: 36 }, (_, i) => i), k: 'k.0.23,m.29.23' }
  const result = await p.request.post(origin + '/api/share', { data: { data }, headers: { origin } })
  assert.equal(result.status(), 200)
  const { id } = await result.json()
  await p.goto(origin + '/b/' + id)
  await p.waitForSelector('.gate.is-share')
  assert.equal(await p.locator('meta[name=robots]').getAttribute('content'), 'noindex, follow')
  await p.click('#gateBtn')
  await p.waitForFunction(() => app.state.duration && app.state.take?.events.length === 2 &&
    !document.body.classList.contains('is-app-loading'), null, { timeout: 20000 })
  const visible = async (selectors, expected) => {
    for (const selector of selectors.split(' ')) assert.equal(await p.locator(selector).isVisible(), expected, song + ' ' + selector)
  }
  await visible('#wbChop #wbEffects #wbMixer #splitOpen #keyKnobs #resetShape #revKey #ringKey #takeLayer #drawNote #makeLoop #arrange', false)
  await visible('#captureBtn #hearKey #srcTabAdd #metroOpen #drumOpen #recBtn #takePlay #wbExport', true)
  assert.equal(await p.textContent('#captureBtn'), song.startsWith('sc:') ? 'Use song spot' : 'Use video spot')
  await p.click('#shareBtn')
  await visible('#shareVideoItem', false)
  await visible('#shareLinkItem', true)
  await p.click('#shareBtn')

  const file = await pianoFile()
  await p.setInputFiles('#fileInput', file)
  await p.click('.add-opt[data-role=melody]')
  await p.click('.src-tab-ex .src-tab-label')
  await p.waitForSelector('#keyPitch')
  await visible('#wbChop #wbEffects #keyStretch #revKey', true)
  await visible('#wbMixer', false)
  await visible('#splitOpen #captureBtn', false)
  await p.click('#wbEffects')
  assert.match(await p.locator('.wb-panel').innerText(), /added sounds/)
  await p.locator('.wb-panel').getByRole('button', { name: 'Close' }).click()
  await p.click('.src-tab-x')
  await visible('#wbEffects #keyKnobs', false)
  await visible('#captureBtn', true)

  await p.setInputFiles('#fileInput', file)
  await p.click('.add-opt[data-role=replace]')
  await p.waitForSelector('#splitOpen')
  await visible('#wbEffects #keyKnobs', true)
  await p.click('#shareBtn')
  await visible('#shareVideoItem', true)
  await p.close()
  console.log('Shared song, added sound and replacement passed', song)
}

async function instruments() {
  const p = await open(390, '/?site=app')
  const sheet = p.locator('.wb-panel')
  const action = name => sheet.getByRole('button', {name,exact:true}).click()
  await p.waitForFunction(() => window.app?.state.take?.events.length === 12 && !document.body.classList.contains('is-app-loading'))
  const ms = await p.evaluate(() => app.state.take.loopMs)
  await p.click('#performBtn')
  for (const [width,height] of [[844,390],[390,844]]) {
    await p.setViewportSize({width,height})
    await p.waitForFunction(() => {
      const first = document.querySelector('.pad').getBoundingClientRect()
      const last = [...document.querySelectorAll('.pad')].at(-1).getBoundingClientRect()
      return first.height > 45 && last.bottom > innerHeight * .85 && last.bottom <= innerHeight
    })
  }
  await p.click('#performBtn')
  await p.click('#wbMixer')
  await action('Duplicate')
  assert.equal(await p.evaluate(()=>app.state.take.events.length),16)
  await action('Undo')
  assert.equal(await p.evaluate(()=>app.state.take.events.length),12)
  await action('Redo')
  assert.equal(await p.evaluate(()=>app.state.take.events.length),16)
  await action('Undo')
  await p.getByLabel('Track name').fill('Cloud')
  await p.getByLabel('Cloud pan').fill('-55')
  await p.getByLabel('Cloud effect').selectOption('3')
  await action('▶ Beat')
  await p.waitForFunction(()=>[...document.querySelectorAll('.wb-meter')].some(m=>+m.style.getPropertyValue('--level')>.001))
  await action('■ Stop')
  await action('Close')
  await p.click('#wbEffects')
  await action('Lo-fi')
  assert.equal(await p.evaluate(()=>app.state.fx.e),'vinyl')
  await action('SP-1200')
  assert.equal(await p.evaluate(()=>app.state.fx.e),'sp')
  await action('Clean')
  await action('Close')
  await p.click('#wbChop')
  await action('Drums')
  await p.getByLabel('Slice count').selectOption('8')
  const board = await p.locator('.slice-board').boundingBox()
  const edge = await p.locator('.slice-board i').nth(1).boundingBox()
  await p.mouse.move(edge.x+7,board.y+60)
  await p.mouse.down()
  await p.mouse.move(edge.x+14,board.y+60,{steps:4})
  await p.mouse.up()
  await action('Set 8 pads')
  assert.ok(await p.evaluate(()=>app.state.keyFx[0].len>0))
  await p.keyboard.press('Control+z')
  assert.equal(await p.evaluate(()=>app.state.keyFx[0]),null)
  await p.keyboard.press('Control+Shift+z')
  assert.ok(await p.evaluate(()=>app.state.keyFx[0].len>0))
  await p.click('#wbChop')
  await action('Play as instrument')
  await action('Map 16 pads')
  assert.equal(await p.evaluate(()=>app.state.keyFx[2].st),3)
  await p.keyboard.press('Control+z')
  await p.click('#wbMixer')
  assert.equal(await p.getByLabel('Cloud pan').inputValue(),'-55')
  await action('Close')
  await p.click('#wbExport')
  await action('44.1 kHz')
  const [wav] = await Promise.all([p.waitForEvent('download'),action('Download WAV')])
  const bytes=await readFile(await wav.path())
  assert.equal(bytes.readUInt32LE(24),44100)
  assert.equal(bytes.readUInt16LE(34),24)
  const at=bytes.indexOf('data',36)
  assert.equal(bytes.readUInt32LE(at+4),Math.round(ms*44.1)*6)
  assert.ok(bytes.subarray(at+8).some(v=>v!==0))
  await action('Close')
  await p.click('[data-view=tracks]')
  await p.click('#arrange')
  await p.click('[data-act=keep]')
  await p.locator('[data-act=mute]').first().click()
  await p.click('[data-act=keep]')
  await p.click('[data-act=make]')
  await p.waitForSelector('.ly-ent')
  await p.click('#arrange')
  assert.ok(await p.locator('#board').isVisible())
  await p.close()
  console.log('Performance, mixer, undo, chops, instrument, versions, WAV and arrangement passed')
}

async function responsive() {
  const p = await open(360, '/?site=landing')
  const sizes = [360, 375, 390, 430, 768, 900, 901, 1024, 1280, 1440]
  async function resize(selector) {
    for (const width of sizes) {
      await p.setViewportSize({ width, height: 830 })
      await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const fits = await p.evaluate(selector => {
        const element = document.querySelector(selector)
        return document.documentElement.scrollWidth <= innerWidth &&
          element.getBoundingClientRect().right <= innerWidth + 1
      }, selector)
      assert.ok(fits, selector + ' at ' + width)
      if (selector === '#board' && width <= 900) {
        const aligned = await p.evaluate(() => {
          const buttons = ['dailyBtn', 'beatsBtn', 'shareBtn'].map(id => document.getElementById(id))
          const [daily, beats, share] = buttons
          const icon = b => b.querySelector('.ico').getBoundingClientRect().height
          return daily.offsetWidth === daily.offsetHeight && daily.offsetWidth === share.offsetWidth &&
            buttons.every(b => b.offsetHeight === daily.offsetHeight) && icon(daily) >= icon(beats)
        })
        assert.ok(aligned, 'Daily button at ' + width)
      }
    }
  }
  await p.waitForSelector('.demo-key')
  await resize('#demoBoard')
  await p.click('.l-nav .js-start')
  await p.waitForSelector('.pad')
  await resize('#board')
  await p.click('button[data-layout="36"]')
  assert.equal(await p.locator('.pad').count(), 36)
  await p.click('button[data-layout="16"]')
  assert.equal(await p.locator('.pad').count(), 16)
  await p.close()
  console.log('Responsive layouts passed', sizes.join(', '))
}

async function microphone() {
  const p = await open(1280, '/?site=app')
  await p.waitForSelector('.pad')
  // Generate a sine-wave stream in the page. Never open a hardware microphone.
  await p.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext()
      const stream = audio.createMediaStreamDestination()
      const tone = audio.createOscillator()
      tone.connect(stream)
      tone.start()
      return stream.stream
    }
  })
  await p.click('#barRecord')
  await p.waitForFunction(() => app.audio.state.mic?.state === 'rec')
  await p.waitForTimeout(1200)
  await p.click('#barRecord')
  await p.waitForFunction(() => app.audio.state.origin === 'rec' && app.state.duration > 0.5)
  await p.close()
  console.log('Microphone control, MediaRecorder and decode passed')
}

try {
  for (const check of [instruments, responsive, microphone, routes, () => embeddedSong('5yBBaK1vGh4'), () => embeddedSong('sc:example/test'),
    unavailableSong, () => landing(1366), () => landing(390), () => studio(1366), () => studio(390)]) {
    try { await check() } catch (e) { console.error(e); failures.push(e.message) }
  }
  assert.deepEqual(failures, [])
} finally { await browser.close() }
