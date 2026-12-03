/** 좁은 화면(360px·가로 844×390) 레이아웃과 로그인 유지 확인 — 빠른 점검용. */
import { chromium } from 'playwright-core'
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { startMockDrive } from './mock-gas.mjs'

const DIST = '/workspace/work/hwp-web/dist'
const PORT = 8794
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
}
const server = createServer(async (req, res) => {
  try {
    const u = new URL(req.url, `http://127.0.0.1:${PORT}`)
    let rel = decodeURIComponent(u.pathname).replace(/^\/hwp-web\//, '')
    if (!rel || rel.endsWith('/')) rel += 'index.html'
    const f = join(DIST, rel)
    const i = await stat(f)
    res.writeHead(200, { 'content-type': MIME[extname(f)] || 'application/octet-stream', 'content-length': i.size })
    createReadStream(f).pipe(res)
  } catch {
    res.writeHead(404)
    res.end()
  }
})
await new Promise((ok) => server.listen(PORT, '127.0.0.1', ok))
const mock = await startMockDrive({ port: 8792 })
const browser = await chromium.launch({
  executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
  headless: true,
  args: ['--no-sandbox'],
})
const ctx = await browser.newContext({
  viewport: { width: 360, height: 740 },
  deviceScaleFactor: 2,
  hasTouch: true,
  isMobile: true,
  locale: 'ko-KR',
})
await ctx.addInitScript(([ep]) => {
  try {
    localStorage.setItem('hwp-web:drive:endpoint', ep)
  } catch {}
}, [mock.url])
const page = await ctx.newPage()
await page.goto(`http://127.0.0.1:${PORT}/hwp-web/`, { waitUntil: 'load', timeout: 120000 })
await page.waitForSelector('#hwp-file-bar', { timeout: 60000 })
await page.waitForFunction(
  () => window.rhwpStudio?.host && window.rhwpStudio?.automation?.isEnabled('file:save') === true,
  { timeout: 120000 },
)
await page.waitForTimeout(800)
const bar = await page.locator('#hwp-file-bar').boundingBox()
const overflow360 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
console.log('360px bar', JSON.stringify(bar), 'overflow', overflow360)
await page.screenshot({ path: join(DIST, '..', 'artifacts', 'phone-20-360px.png') })

// 로그인 → 새로 고침 → 로그인 유지
await page.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
await page.waitForSelector('.hwp-sheet input[name="id"]', { timeout: 20000 })
await page.fill('.hwp-sheet input[name="id"]', 'test')
await page.fill('.hwp-sheet input[name="pw"]', 'test1234')
await page.locator('.hwp-sheet button.hwp-btn--primary').click()
await page.waitForFunction(() => !!localStorage.getItem('hwp-web:drive:session'), { timeout: 30000 })
await page.locator('.hwp-sheet__close').click()
await page.reload({ waitUntil: 'load' })
await page.waitForSelector('#hwp-file-bar', { timeout: 60000 })
await page.waitForTimeout(1500)
const account = await page.locator('#hwp-file-bar .hwp-file-bar__account').innerText()
const signed = await page.evaluate(() => !!localStorage.getItem('hwp-web:drive:session'))
console.log('after reload: session', signed, 'account button', JSON.stringify(account))
await page.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
await page.waitForSelector('.hwp-sheet .hwp-file, .hwp-sheet .hwp-empty', { timeout: 30000 })
console.log('drive list opens without login:', !(await page.locator('.hwp-sheet input[name="id"]').count()))
await page.locator('.hwp-sheet__close').click()

// 가로(844×390)
await page.setViewportSize({ width: 844, height: 390 })
await page.waitForTimeout(800)
const landBar = await page.locator('#hwp-file-bar').boundingBox()
const landOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
const menuHidden = await page.evaluate(() => getComputedStyle(document.getElementById('menu-bar')).display === 'none')
console.log('landscape bar', JSON.stringify(landBar), 'overflow', landOverflow, 'menu hidden', menuHidden)
await page.screenshot({ path: join(DIST, '..', 'artifacts', 'phone-21-landscape.png') })

await browser.close()
server.close()
mock.server.close()
