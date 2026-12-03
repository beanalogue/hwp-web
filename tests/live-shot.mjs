/**
 * Screenshot of the DEPLOYED site at a given viewport.
 *
 *   BASE_URL=https://beanalogue.github.io/hwp-web/ node tests/live-shot.mjs 834x1112 live-tablet-portrait
 */
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const APP = resolve(new URL('..', import.meta.url).pathname)
const SAMPLE = '/workspace/documents/lim-alcohol-cp/임상전문가_자문의견서_권찬영.hwp'
const BASE = (process.env.BASE_URL || 'https://beanalogue.github.io/hwp-web/').replace(/\/?$/, '/')

const [size, name = 'live-shot'] = process.argv.slice(2)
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
const errors = []
const page = await context.newPage()
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
page.on('pageerror', (e) => errors.push(String(e)))
await page.goto(BASE, { waitUntil: 'load' })
await page.waitForSelector('#hwp-file-bar')
await page.waitForFunction(() => window.rhwpStudio?.automation?.isEnabled('file:save') === true, { timeout: 120000 })
await page.setInputFiles('#file-input', SAMPLE)
await page.waitForFunction(() => document.title.includes('권찬영'), { timeout: 60000 }).catch(() => {})
await page.waitForTimeout(3000)
await mkdir(join(APP, 'artifacts'), { recursive: true })
const out = join(APP, 'artifacts', `${name}.png`)
await page.screenshot({ path: out })
console.log(`saved ${out} (${width}x${height}) url=${page.url()} title=${await page.title()}`)
console.log(`console errors: ${errors.length}`, errors.slice(0, 5))
await browser.close()
