/**
 * Loads the built site at one viewport and saves a screenshot — for the tablet portrait /
 * landscape shots the main check does not cover.
 *
 *   node tests/viewport-shot.mjs 834x1112 tabport
 */
import { createServer } from 'node:http'
import { stat, mkdir } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const APP = resolve(new URL('..', import.meta.url).pathname)
const DIST = join(APP, 'dist')
const BASE = '/hwp-web/'
const PORT = 8797
const SAMPLE = '/workspace/documents/lim-alcohol-cp/임상전문가_자문의견서_권찬영.hwp'
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.json': 'application/json', '.woff2': 'font/woff2',
  '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
}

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
    res.writeHead(404)
    res.end('nf')
  }
})
await new Promise((ok) => server.listen(PORT, '127.0.0.1', ok))

const [size, name = 'shot'] = process.argv.slice(2)
const [width, height] = (size || '834x1112').split('x').map(Number)

const browser = await chromium.launch({
  executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
  env: { ...process.env, LD_LIBRARY_PATH: `/workspace/work/chromedeps/root/usr/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH || ''}` },
})
const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: true })
await context.addInitScript(() => {
  delete window.showOpenFilePicker
  delete window.showSaveFilePicker
  const start = () =>
    new MutationObserver(() => {
      for (const overlay of document.querySelectorAll('.modal-overlay')) {
        const web = [...overlay.querySelectorAll('button')].find((b) => (b.textContent || '').includes('대체 글꼴로 보기'))
        if (web && !web.dataset.hwpAuto) {
          web.dataset.hwpAuto = '1'
          web.click()
        }
      }
    }).observe(document.documentElement, { childList: true, subtree: true })
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true })
  else start()
})
const page = await context.newPage()
await page.goto(`http://127.0.0.1:${PORT}${BASE}`, { waitUntil: 'load' })
await page.waitForSelector('#hwp-file-bar')
await page.waitForFunction(() => window.rhwpStudio?.automation?.isEnabled('file:save') === true, { timeout: 120000 })
await page.setInputFiles('#file-input', SAMPLE)
await page.waitForFunction(() => document.title.includes('권찬영'), { timeout: 60000 }).catch(() => {})
await page.waitForTimeout(3000)
await mkdir(join(APP, 'artifacts'), { recursive: true })
const out = join(APP, 'artifacts', `${name}.png`)
await page.screenshot({ path: out })
console.log(`saved ${out} (${width}x${height})`)
await browser.close()
server.close()
