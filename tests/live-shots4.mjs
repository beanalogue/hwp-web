/**
 * 라이브 휴대폰(390×844) 화면 캡처 — 새 메뉴·문서함 배지·스파크 AI 시트.
 * 시험용 .docx 를 개인_test 에 잠깐 올려 배지 화면을 찍고, 끝나면 휴지통으로 옮긴다.
 *
 *   node tests/live-shots4.mjs
 */
import { execFileSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const APP = resolve(new URL('..', import.meta.url).pathname)
const BASE_URL = (process.env.BASE_URL || 'https://beanalogue.github.io/hwp-web/').replace(/\/?$/, '/')
const API = join(APP, '..', 'hwp-drive-gas', 'api.py')
const OUT = join(APP, 'artifacts', 'live')
const ID = process.env.DRIVE_ID || 'test'
const PW = process.env.DRIVE_PW || 'test2026'
const NAME = `모바일_배지_시험_${Date.now()}.docx`

const api = (...args) => JSON.parse(execFileSync('python3', [API, ...args], { encoding: 'utf8' }).trim().split('\n').pop())

async function main() {
  await mkdir(OUT, { recursive: true })
  const uploaded = api('upload', join(APP, 'tests/fixtures/docx-sample.docx'), NAME, ID, PW)
  const fileId = uploaded.file.id
  api('status', fileId, 'review', ID, PW)
  const browser = await chromium.launch({
    executablePath: process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
    env: { ...process.env, LD_LIBRARY_PATH: `/workspace/work/chromedeps/root/usr/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH || ''}` },
  })
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: 'ko-KR',
      timezoneId: 'Asia/Seoul',
      userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S928N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    })
    await context.addInitScript(() => {
      // @ts-ignore
      delete window.showOpenFilePicker
      // @ts-ignore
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
    })
    const page = await context.newPage()
    await page.goto(BASE_URL, { waitUntil: 'load', timeout: 120000 })
    await page.waitForSelector('#hwp-file-bar', { timeout: 60000 })

    // ☰ 메뉴 — 새 항목
    await page.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await page.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 15000 })
    await page.screenshot({ path: join(OUT, 'live-phone-menu.png') })
    await page.locator('.hwp-sheet__close').click()

    // 로그인 → 개인_test 목록 배지
    await page.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
    await page.waitForSelector('.hwp-sheet input[name="id"]', { timeout: 20000 })
    await page.fill('.hwp-sheet input[name="id"]', ID)
    await page.fill('.hwp-sheet input[name="pw"]', PW)
    await page.locator('.hwp-sheet button.hwp-btn--primary').click()
    await page.waitForSelector('.hwp-sheet .hwp-file', { timeout: 40000 })
    await page.locator('.hwp-sheet .hwp-file').filter({ has: page.locator('.hwp-file__name', { hasText: `개인_${ID}` }) }).first().locator('.hwp-file__open').click()
    await page.waitForFunction(
      (name) => [...document.querySelectorAll('.hwp-sheet .hwp-file__name')].some((n) => n.textContent === name),
      NAME,
      { timeout: 40000 },
    )
    await page.screenshot({ path: join(OUT, 'live-phone-drive-badges.png') })
    await page.locator('.hwp-sheet__close').click()

    // 스파크 AI 시트
    await page.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await page.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 15000 })
    await page.locator('.hwp-sheet .hwp-menu__item[data-item="spark-ai"]').click()
    await page.waitForSelector('.hwp-ai', { timeout: 15000 })
    await page.screenshot({ path: join(OUT, 'live-phone-spark-ai.png') })
    console.log('saved live-phone-menu.png · live-phone-drive-badges.png · live-phone-spark-ai.png')
  } finally {
    await browser.close()
    try {
      api('status', fileId, '', ID, PW)
      console.log(JSON.stringify(api('trash', fileId, ID, PW)))
    } catch (error) {
      console.log(`cleanup: ${error}`)
    }
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
