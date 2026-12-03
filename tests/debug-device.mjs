import { createServer } from 'node:http'
import { stat, mkdir } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const APP = resolve(new URL('..', import.meta.url).pathname)
const DIST = join(APP, 'dist')
const BASE = '/hwp-web/'
const PORT = 8795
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
  } catch { res.writeHead(404); res.end('nf') }
})
await new Promise((ok) => server.listen(PORT, '127.0.0.1', ok))
await mkdir(join(APP, 'artifacts'), { recursive: true })
const browser = await chromium.launch({
  executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
  env: { ...process.env, LD_LIBRARY_PATH: `/workspace/work/chromedeps/root/usr/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH || ''}` },
})
const device = process.argv[2] || 'phone'
const sizes = { phone: [390, 844], tabport: [834, 1112], tabland: [1112, 834] }
const [w, h] = sizes[device]
const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, hasTouch: true, isMobile: device === 'phone' })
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
page.on('console', (m) => { if (m.type() === 'error') console.log('[err]', m.text().slice(0, 160)) })
page.on('pageerror', (e) => console.log('[pageerror]', e.message))
await page.goto(`http://127.0.0.1:${PORT}${BASE}`, { waitUntil: 'load' })
await page.waitForSelector('#hwp-file-bar')
await page.waitForFunction(() => window.rhwpStudio?.automation?.listCommands().length > 0, { timeout: 60000 })
await page.setInputFiles('#file-input', SAMPLE)
for (let i = 0; i < 20; i++) {
  await page.waitForTimeout(1000)
  const s = await page.evaluate(() => ({
    title: document.title,
    status: document.getElementById('status-bar')?.textContent?.replace(/\s+/g, ' ').slice(0, 80),
    canvases: document.querySelectorAll('#scroll-content canvas').length,
    layout: (() => {
      const el = (id) => document.getElementById(id)?.getBoundingClientRect().height ?? 0
      return { menu: el('menu-bar'), icon: el('icon-toolbar'), style: el('style-bar'), ruler: el('h-ruler'), bar: el('hwp-file-bar') }
    })(),
  }))
  if (i % 3 === 0) console.log(`t+${i + 1}s`, JSON.stringify(s))
  if (s.title.includes('권찬영')) { console.log('loaded at', i + 1, 's'); break }
}
await page.screenshot({ path: join(APP, 'artifacts', `${device}-check.png`) })
await browser.close()
server.close()
