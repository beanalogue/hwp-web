import { createServer } from 'node:http'
import { stat, mkdir } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const APP = resolve(new URL('..', import.meta.url).pathname)
const DIST = join(APP, 'dist')
const BASE = '/hwp-web/'
const PORT = 8794
const SAMPLE = '/workspace/documents/lim-alcohol-cp/임상전문가_자문의견서_권찬영.hwp'
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' }

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
    let rel = decodeURIComponent(url.pathname).slice(BASE.length)
    if (rel === '') rel = 'index.html'
    const file = join(DIST, rel)
    const info = await stat(file)
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'content-length': info.size })
    createReadStream(file).pipe(res)
  } catch {
    res.writeHead(404); res.end('nf')
  }
})
await new Promise((ok) => server.listen(PORT, '127.0.0.1', ok))
await mkdir(join(APP, 'artifacts'), { recursive: true })

const browser = await chromium.launch({
  executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
  env: { ...process.env, LD_LIBRARY_PATH: `/workspace/work/chromedeps/root/usr/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH || ''}` },
})
const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, acceptDownloads: true })
await context.addInitScript(() => {
  delete window.showOpenFilePicker
  delete window.showSaveFilePicker
  const start = () => new MutationObserver(() => {
    for (const overlay of document.querySelectorAll('.modal-overlay')) {
      const web = [...overlay.querySelectorAll('button')].find((b) => (b.textContent || '').includes('대체 글꼴로 보기'))
      if (web && !web.dataset.hwpAuto) { web.dataset.hwpAuto = '1'; web.click() }
    }
  }).observe(document.documentElement, { childList: true, subtree: true })
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true })
  else start()
})
const page = await context.newPage()
page.on('download', (d) => console.log('[download]', d.suggestedFilename()))
page.on('console', (m) => { if (m.type() === 'error') console.log('[console.error]', m.text().slice(0, 200)) })
page.on('pageerror', (e) => console.log('[pageerror]', e.message))
await page.goto(`http://127.0.0.1:${PORT}${BASE}`, { waitUntil: 'load' })
await page.waitForSelector('#hwp-file-bar')
await page.waitForFunction(() => window.rhwpStudio?.automation?.listCommands().length > 0, { timeout: 60000 })
await page.waitForTimeout(1500)
await page.setInputFiles('#file-input', SAMPLE)
await page.waitForTimeout(9000)
console.log('title', await page.title())

// edit: click inside the body text (viewport coords from the rendering) and type
await page.mouse.click(520, 590)
await page.waitForTimeout(500)
console.log('activeElement', await page.evaluate(() => document.activeElement?.tagName + '/' + (document.activeElement?.id || document.activeElement?.className)))
await page.keyboard.type('웹편집테스트')
await page.waitForTimeout(1200)
console.log('title after type', await page.title())
await page.screenshot({ path: join(APP, 'artifacts', 'debug-edit.png') })

// save as HWP
await page.locator('#hwp-file-bar button[data-cmd="file:save-as-hwp"]').click()
await page.waitForTimeout(1500)
console.log('save dialog input value', await page.locator('.modal-overlay input').first().inputValue().catch(() => 'n/a'))
const okBtn = page.locator('.modal-overlay .dialog-btn-primary:visible').last()
console.log('ok count', await okBtn.count(), 'text', await okBtn.textContent().catch(() => 'n/a'))
const dl = page.waitForEvent('download', { timeout: 15000 }).catch(() => null)
if (await okBtn.count()) { await okBtn.click(); console.log('clicked OK') }
for (let i = 0; i < 8; i++) {
  await page.waitForTimeout(500)
  console.log(`after ok t+${(i + 1) * 0.5}s`, JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.modal-overlay')].map((o) => o.textContent.replace(/\s+/g, ' ').slice(0, 120)))))
}
const got = await dl
console.log('download', got ? got.suggestedFilename() : 'none')
console.log('overlays after ok', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.modal-overlay')].map((o) => o.textContent.replace(/\s+/g, ' ').slice(0, 300)))))
await page.screenshot({ path: join(APP, 'artifacts', 'debug-save.png') })

await browser.close()
server.close()
