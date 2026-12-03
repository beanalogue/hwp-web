/**
 * 보고용 스크린샷 — 라이브 사이트의 휴대폰·태블릿 화면.
 *
 *   BASE_URL=https://beanalogue.github.io/hwp-web/ node tests/live-shots.mjs
 */
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const APP = resolve(new URL('..', import.meta.url).pathname)
const BASE = (process.env.BASE_URL || 'https://beanalogue.github.io/hwp-web/').replace(/\/?$/, '/')
const OUT = join(APP, 'artifacts')

const browser = await chromium.launch({
  executablePath: process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  env: { ...process.env, LD_LIBRARY_PATH: `/workspace/work/chromedeps/root/usr/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH || ''}` },
})

const init = () => {
  delete window.showOpenFilePicker
  delete window.showSaveFilePicker
  const answer = () => {
    for (const overlay of document.querySelectorAll('.modal-overlay')) {
      const web = [...overlay.querySelectorAll('button')].find((b) => (b.textContent || '').includes('대체 글꼴로 보기'))
      if (web && !web.dataset.hwpAuto) {
        web.dataset.hwpAuto = '1'
        web.click()
      }
    }
  }
  const start = () => new MutationObserver(answer).observe(document.documentElement, { childList: true, subtree: true })
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true })
  else start()
}

try {
  // 휴대폰
  const phoneCtx = await browser.newContext({
    viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    locale: 'ko-KR', timezoneId: 'Asia/Seoul',
    userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S928N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  })
  await phoneCtx.addInitScript(init)
  const phone = await phoneCtx.newPage()
  await phone.goto(BASE, { waitUntil: 'load', timeout: 120000 })
  await phone.waitForFunction(() => window.rhwpStudio?.automation?.isEnabled('file:save') === true, { timeout: 120000 })
  await phone.waitForTimeout(1500)
  await phone.screenshot({ path: join(OUT, 'live-phone-bar.png') })

  // 새 문서 시트(서식) — 휴대폰에서는 ☰ 시트에 있다
  await phone.locator('#hwp-file-bar .hwp-file-bar__menu').click()
  await phone.locator('.hwp-sheet:visible .hwp-menu__item', { hasText: '새 문서' }).first().click()
  await phone.waitForSelector('.hwp-sheet:visible .hwp-template', { timeout: 20000 })
  await phone.waitForTimeout(400)
  await phone.screenshot({ path: join(OUT, 'live-phone-templates.png') })

  // 서식 열기
  await phone.locator('.hwp-sheet:visible .hwp-template', { hasText: '회의록' }).first().click()
  await phone.waitForTimeout(3500)
  await phone.screenshot({ path: join(OUT, 'live-phone-template-open.png') })

  // 로그인 시트
  await phone.locator('button[data-cmd="drive:open"]').click()
  await phone.waitForTimeout(1500)
  await phone.screenshot({ path: join(OUT, 'live-phone-login.png') })
  await phoneCtx.close()

  // 태블릿
  const tabletCtx = await browser.newContext({ viewport: { width: 1024, height: 768 }, deviceScaleFactor: 2, locale: 'ko-KR', timezoneId: 'Asia/Seoul' })
  await tabletCtx.addInitScript(init)
  const tablet = await tabletCtx.newPage()
  await tablet.goto(BASE, { waitUntil: 'load', timeout: 120000 })
  await tablet.waitForFunction(() => window.rhwpStudio?.automation?.isEnabled('file:save') === true, { timeout: 120000 })
  await tablet.waitForTimeout(1500)
  await tablet.locator('button[data-cmd="file:new-doc"]').click()
  await tablet.waitForSelector('.hwp-sheet:visible .hwp-template', { timeout: 20000 })
  await tablet.waitForTimeout(400)
  await tablet.screenshot({ path: join(OUT, 'live-tablet-templates.png') })
  await tablet.locator('.hwp-sheet:visible .hwp-template', { hasText: 'S&R Lab 공문' }).first().click()
  await tablet.waitForTimeout(3500)
  await tablet.screenshot({ path: join(OUT, 'live-tablet-doc.png') })
  await tabletCtx.close()

// 마지막 작업 이어쓰기 화면(로그인 뒤) — 임시저장이 생길 때까지 기다렸다가 찍는다
{
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ko-KR', timezoneId: 'Asia/Seoul' })
  await ctx.addInitScript(init)
  const page = await ctx.newPage()
  await page.goto(BASE, { waitUntil: 'load', timeout: 120000 })
  await page.waitForFunction(() => window.rhwpStudio?.automation?.isEnabled('file:save') === true, { timeout: 120000 })
  const box = await page.locator('#scroll-content canvas').first().boundingBox()
  await page.touchscreen.tap(box.x + box.width * 0.4, box.y + box.height * 0.25)
  await page.keyboard.insertText('임시저장 확인')
  let drafts = []
  for (let i = 0; i < 15; i += 1) {
    await page.waitForTimeout(1000)
    drafts = await page.evaluate(() => window.rhwpStudio.host.autosave.drafts())
    if (drafts.length) break
  }
  await page.locator('button[data-cmd="drive:open"]').click()
  await page.waitForTimeout(1500)
  if (await page.locator('.hwp-sheet input[name="id"]').count()) {
    await page.locator('.hwp-sheet input[name="id"]').fill('test')
    await page.locator('.hwp-sheet input[name="pw"]').fill('test2026')
    await page.locator('.hwp-sheet button.hwp-btn--primary').click()
    await page.waitForSelector('.hwp-sheet .hwp-drive', { timeout: 60000 }).catch(() => {})
    await page.waitForTimeout(3000)
  }
  await page.waitForTimeout(1500)
  await page.screenshot({ path: join(OUT, 'live-phone-resume.png') })
  await page.evaluate(() => window.rhwpStudio.host.autosave.clear()).catch(() => {})
  await ctx.close()
}
} finally {
  await browser.close()
}

