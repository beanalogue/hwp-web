/**
 * 라이브(배포본)에서 추가 4종을 실제 문서함(Apps Script 버전 4)·실제 Drive 로 확인한다.
 *
 *   node tests/live-features.mjs
 *
 * 개인_test 폴더에 시험용 .docx 를 올려 ①목록에 보이는지 ②배지가 실제 서버에 저장되는지
 * ③Word 보기로 열리는지 확인하고, HWP 문서를 열어 ④Word(.docx) 내려받기 ⑤스파크 AI 시트를
 * 확인한 뒤 올린 시험 파일은 휴지통으로 옮긴다.
 */
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import mammoth from 'mammoth'
import JSZip from 'jszip'

const APP = resolve(new URL('..', import.meta.url).pathname)
const BASE_URL = (process.env.BASE_URL || 'https://beanalogue.github.io/hwp-web/').replace(/\/?$/, '/')
const API = join(APP, '..', 'hwp-drive-gas', 'api.py')
const OUT = join(APP, 'artifacts', 'live')
const ID = process.env.DRIVE_ID || 'test'
const PW = process.env.DRIVE_PW || 'test2026'
const TEST_NAME = `E2E_상태시험_${Date.now()}.docx`

const api = (...args) => {
  const out = execFileSync('python3', [API, ...args], { encoding: 'utf8' })
  return JSON.parse(out.trim().split('\n').pop())
}

const checks = []
function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

async function main() {
  await mkdir(OUT, { recursive: true })
  const uploaded = api('upload', join(APP, 'tests/fixtures/docx-sample.docx'), TEST_NAME, ID, PW)
  const fileId = uploaded.file.id
  console.log(`올림: ${uploaded.file.name} (${fileId}) · ${uploaded.folder.name}`)
  let browser
  const pageErrors = []
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
      env: { ...process.env, LD_LIBRARY_PATH: `/workspace/work/chromedeps/root/usr/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH || ''}` },
    })
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 2,
      acceptDownloads: true,
      locale: 'ko-KR',
      timezoneId: 'Asia/Seoul',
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
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    await page.goto(BASE_URL, { waitUntil: 'load', timeout: 120000 })
    await page.waitForSelector('#hwp-file-bar', { timeout: 60000 })
    const version = await page.evaluate(async () => {
      const response = await fetch(
        'https://script.google.com/macros/s/AKfycbxVhPrX8IUWNft2tLKpO0J2IpZ4KH-ujlOmQqPnkY1Y1NP7W6w-fLsBFRKhR9RHtI8m/exec',
        { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'ping' }) },
      )
      return response.json()
    })
    check('라이브 백엔드가 버전 4(상태·docx)로 배포돼 있다', version && version.version === 4, JSON.stringify(version))

    const rowByName = (name) =>
      page.locator('.hwp-sheet .hwp-file').filter({ has: page.locator('.hwp-file__name', { hasText: name }) }).first()

    await page.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
    await page.waitForSelector('.hwp-sheet input[name="id"]', { timeout: 20000 })
    await page.fill('.hwp-sheet input[name="id"]', ID)
    await page.fill('.hwp-sheet input[name="pw"]', PW)
    await page.locator('.hwp-sheet button.hwp-btn--primary').click()
    await page.waitForSelector('.hwp-sheet .hwp-file', { timeout: 40000 })
    await rowByName(`개인_${ID}`).locator('.hwp-file__open').click()
    await page.waitForFunction(
      (name) => [...document.querySelectorAll('.hwp-sheet .hwp-file__name')].some((n) => n.textContent === name),
      TEST_NAME,
      { timeout: 40000 },
    )
    check('라이브 드라이브 목록에 .docx 가 보인다', true, TEST_NAME)

    const docxRow = page
      .locator('.hwp-sheet .hwp-file')
      .filter({ has: page.locator('.hwp-file__name', { hasText: TEST_NAME }) })
      .first()
    await docxRow.locator('.hwp-badge').click()
    await page.waitForFunction(
      (name) => {
        const row = [...document.querySelectorAll('.hwp-sheet .hwp-file')]
          .find((node) => (node.querySelector('.hwp-file__name')?.textContent || '') === name)
        return row && row.querySelector('.hwp-badge')?.textContent.trim() === '작성중'
      },
      TEST_NAME,
      { timeout: 20000 },
    )
    const serverState = api('status', fileId, 'review', ID, PW)
    check('배지를 누르면 실제 서버에 상태가 저장된다', serverState.ok === true, JSON.stringify(serverState))
    // 서버에서 바꾼 상태가 새로 고침한 목록에 보인다
    await page.locator('.hwp-sheet button', { hasText: '새로 고침' }).click()
    await page.waitForFunction(
      (name) => {
        const row = [...document.querySelectorAll('.hwp-sheet .hwp-file')]
          .find((node) => (node.querySelector('.hwp-file__name')?.textContent || '') === name)
        return row && row.querySelector('.hwp-badge')?.textContent.trim() === '검토요청'
      },
      TEST_NAME,
      { timeout: 30000 },
    )
    check('서버에 저장된 상태가 목록 새로 고침에 그대로 보인다', true, '검토요청')
    await page.screenshot({ path: join(OUT, 'live-drive-docx-status.png') })

    await docxRow.locator('.hwp-file__open').click()
    await page.waitForSelector('.hwp-docx__page', { timeout: 90000 })
    const viewerText = (await page.locator('.hwp-docx__page').innerText()).replace(/\s+/g, ' ').slice(0, 60)
    check('라이브에서 드라이브 .docx 를 Word 보기로 연다', viewerText.length > 10, viewerText)
    await page.screenshot({ path: join(OUT, 'live-docx-viewer.png') })
    await page.locator('.hwp-sheet__close').click()

    // HWP 문서를 열어 Word 내보내기·AI 시트 확인
    await page.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
    await page.waitForSelector('.hwp-sheet .hwp-file', { timeout: 30000 })
    await rowByName('공용폴더').locator('.hwp-file__open').click()
    await page.waitForFunction(
      () => [...document.querySelectorAll('.hwp-sheet .hwp-file__name')].some((n) => /\.hwp$/i.test(n.textContent || '')),
      { timeout: 40000 },
    )
    const hwpRow = page
      .locator('.hwp-sheet .hwp-file')
      .filter({ has: page.locator('.hwp-file__name', { hasText: /\.hwp$/i }) })
      .first()
    const hwpName = (await hwpRow.locator('.hwp-file__name').innerText()).trim()
    await hwpRow.locator('.hwp-file__open').click()
    await page.waitForFunction((name) => document.title.includes(name.replace(/\.hwp$/i, '')), hwpName, { timeout: 90000 })
    await page.waitForTimeout(2500)
    await page.locator('#hwp-file-bar .hwp-file-bar__status').click()
    await page.waitForFunction(
      () => document.querySelector('#hwp-file-bar .hwp-file-bar__status')?.textContent.trim() === '작성중',
      { timeout: 20000 },
    )
    check('라이브: 드라이브 문서 상단 바 배지를 눌러 상태를 바꾼다', true, hwpName)

    await page.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await page.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 10000 })
    await page.locator('.hwp-sheet .hwp-menu__item[data-item="docx-save"]').click()
    await page.waitForSelector('.hwp-sheet .hwp-input', { timeout: 10000 })
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 120000 }),
      page.locator('.hwp-sheet button', { hasText: 'Word(.docx) 내려받기' }).click(),
    ])
    const path = join(OUT, 'live-export.docx')
    await download.saveAs(path)
    const fs = await import('node:fs/promises')
    const bytes = await fs.readFile(path)
    const zip = await JSZip.loadAsync(bytes)
    const xml = await zip.file('word/document.xml').async('string')
    const { value: text } = await mammoth.extractRawText({ buffer: bytes })
    check('라이브: Word(.docx) 저장이 유효한 문서를 내려받는다',
      /\.docx$/i.test(download.suggestedFilename()) && text.length > 100 && /<w:tbl>/.test(xml),
      `${download.suggestedFilename()} · ${text.length}자 · 표 ${(xml.match(/<w:tbl>/g) || []).length}개`)
    await page.screenshot({ path: join(OUT, 'live-docx-export.png') })

    await page.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await page.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 10000 })
    await page.locator('.hwp-sheet .hwp-menu__item[data-item="spark-ai"]').click()
    await page.waitForSelector('.hwp-ai', { timeout: 15000 })
    const aiText = (await page.locator('.hwp-sheet').innerText()).replace(/\s+/g, ' ')
    check('라이브: 스파크 AI 시트가 열리고 4가지 작업이 있다',
      ['맞춤법·문맥 교정', '공문·보고서 톤', '영문 번역', '핵심 요약'].every((t) => aiText.includes(t)),
      aiText.slice(0, 100))
    await page.screenshot({ path: join(OUT, 'live-spark-ai.png') })
    await page.locator('.hwp-sheet__close').click()

    check('페이지 오류 없음', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '))
  } finally {
    // 시험 파일 정리 — 상태도 함께 지운다
    try {
      api('status', fileId, '', ID, PW)
      const trashed = api('trash', fileId, ID, PW)
      console.log(`정리: ${JSON.stringify(trashed)}`)
    } catch (error) {
      console.log(`정리 실패: ${error}`)
    }
    if (browser) await browser.close()
    await writeFile(join(OUT, 'report.json'), JSON.stringify(checks, null, 2))
    const failed = checks.filter((item) => !item.ok)
    console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`)
    if (failed.length) process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
