/**
 * Word(.docx) 가져오기가 시작하는 빈 HWPX 문서를 만든다.
 *
 * 편집기가 처음 열어 주는 빈 문서를 HWPX로 그대로 내보내 `shell/templates/blank.hwpx` 에 둔다.
 * 가져오기는 이 바이트를 host.openBytes 로 열고, 그 위에 Word 문서의 HTML을 붙여 넣는다.
 *
 *   node scripts/make-blank-template.mjs
 */
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat, writeFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const APP = resolve(new URL('..', import.meta.url).pathname)
const DIST = join(APP, 'dist')
const BASE = '/hwp-web/'
const PORT = 8797
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8', '.wasm': 'application/wasm',
  '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
}
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
    let rel = decodeURIComponent(url.pathname).slice(BASE.length)
    if (rel === '' || rel.endsWith('/')) rel += 'index.html'
    const file = join(DIST, rel)
    const info = await stat(file)
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'content-length': info.size })
    createReadStream(file).pipe(res)
  } catch {
    res.writeHead(404)
    res.end('not found')
  }
})
await new Promise((ok) => server.listen(PORT, '127.0.0.1', ok))

const browser = await chromium.launch({
  executablePath: process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
  env: { ...process.env, LD_LIBRARY_PATH: `/workspace/work/chromedeps/root/usr/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH || ''}` },
})
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  await page.goto(`http://127.0.0.1:${PORT}${BASE}`, { waitUntil: 'load', timeout: 120000 })
  await page.waitForFunction(
    () => window.rhwpStudio?.automation?.isEnabled('file:save') === true,
    { timeout: 120000 },
  )
  await page.waitForTimeout(3000)
  const base64 = await page.evaluate(() => {
    const bytes = window.rhwpStudio.host.exportBytes('hwpx')
    let binary = ''
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
    }
    return btoa(binary)
  })
  const bytes = Buffer.from(base64, 'base64')
  await writeFile(join(APP, 'shell', 'templates', 'blank.hwpx'), bytes)
  console.log(`blank.hwpx: ${bytes.length} bytes`)
} finally {
  await browser.close()
  server.close()
}
