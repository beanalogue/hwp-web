import { chromium } from 'playwright-core'
import { join } from 'node:path'

const OUT = '/workspace/work/hwp-web/artifacts'
const URL = 'https://beanalogue.github.io/hwp-web/'
const GAS = 'https://script.google.com/macros/s/AKfycbxVhPrX8IUWNft2tLKpO0J2IpZ4KH-ujlOmQqPnkY1Y1NP7W6w-fLsBFRKhR9RHtI8m/exec'
const browser = await chromium.launch({
  executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  env: { ...process.env, LD_LIBRARY_PATH: `/workspace/work/chromedeps/root/usr/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH || ''}` },
})
const context = await browser.newContext({ viewport: { width: 1112, height: 834 }, deviceScaleFactor: 2, locale: 'ko-KR' })
await context.addInitScript(([endpoint]) => {
  localStorage.setItem('hwp-web:drive:endpoint', endpoint)
  delete window.showOpenFilePicker
  delete window.showSaveFilePicker
}, [GAS])
const page = await context.newPage()
await page.goto(URL, { waitUntil: 'load', timeout: 120000 })
await page.waitForSelector('#hwp-file-bar', { timeout: 60000 })
await page.waitForFunction(() => window.rhwpStudio?.host && window.rhwpStudio?.automation?.isEnabled('file:save') === true, { timeout: 120000 })
await page.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
await page.waitForSelector('.hwp-sheet input[name="id"]', { timeout: 30000 })
await page.fill('.hwp-sheet input[name="id"]', 'test')
await page.fill('.hwp-sheet input[name="pw"]', 'test2026')
await page.locator('.hwp-sheet button.hwp-btn--primary').click()
await page.waitForSelector('.hwp-sheet .hwp-file', { timeout: 60000 })
await page.locator('.hwp-sheet .hwp-file').filter({ has: page.locator('.hwp-file__name', { hasText: '공용폴더' }) }).first().locator('.hwp-file__open').click()
await page.waitForFunction(() => [...document.querySelectorAll('.hwp-sheet .hwp-file__name')].some((n) => /\.hwpx?$/.test(n.textContent || '')), { timeout: 60000 })
await page.waitForTimeout(600)
await page.screenshot({ path: join(OUT, 'tablet-12-shared.png') })
console.log('saved tablet-12-shared.png')
await browser.close()
