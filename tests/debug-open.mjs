import { createServer } from 'node:http'
import { readFile, stat, mkdir } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const APP = resolve(new URL('..', import.meta.url).pathname)
const DIST = join(APP, 'dist')
const BASE = '/hwp-web/'
const PORT = 8793
const SAMPLE = process.env.SAMPLE || '/workspace/documents/lim-alcohol-cp/임상전문가_자문의견서_권찬영.hwp'
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json' }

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
})
const page = await context.newPage()
page.on('console', (m) => console.log(`[console.${m.type()}]`, m.text().slice(0, 300)))
page.on('pageerror', (e) => console.log('[pageerror]', e.message))
await page.goto(`http://127.0.0.1:${PORT}${BASE}`, { waitUntil: 'load' })
await page.waitForSelector('#hwp-file-bar')
await page.waitForTimeout(1500)
console.log('BEFORE UPLOAD', await page.title())
await page.setInputFiles('#file-input', SAMPLE)
for (let i = 0; i < 12; i++) {
  await page.waitForTimeout(1000)
  const state = await page.evaluate(() => ({
    title: document.title,
    status: document.getElementById('status-bar')?.textContent?.replace(/\s+/g, ' ').slice(0, 120),
    dialogs: [...document.querySelectorAll('.modal-overlay')].map((d) => ({
      visible: !!(d.offsetWidth || d.offsetHeight),
      text: d.textContent.replace(/\s+/g, ' ').slice(0, 160),
    })),
  }))
  console.log(`t+${i + 1}s`, JSON.stringify(state))
  if (i === 3) await page.screenshot({ path: join(APP, 'artifacts', 'debug-4s.png') })
  if (i === 9) await page.screenshot({ path: join(APP, 'artifacts', 'debug-10s.png') })
}
await browser.close()
server.close()
