/**
 * 임시저장(복구)과 '마지막 작업 이어쓰기' 검사.
 *
 *  - 문서를 고치고 10초쯤 기다리면 이 기기(IndexedDB)에 임시저장이 남는다
 *  - 드라이브 시트에 그 복구본이 '마지막 작업 이어쓰기'로 뜨고, 눌러서 이어서 연다
 *  - 로그아웃하면 이 기기의 임시저장이 지워진다(공용 기기)
 *
 *   node tests/autosave-resume.mjs
 */
import { createServer } from 'node:http'
import { stat } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const APP = resolve(new URL('..', import.meta.url).pathname)
const DIST = join(APP, 'dist')
const BASE = '/hwp-web/'
const PORT = Number(process.env.PORT || 8794)
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm', '.png': 'image/png', '.ico': 'image/x-icon',
  '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.hwp': 'application/x-hwp', '.hwpx': 'application/hwp+zip',
}

function serve() {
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
  return new Promise((ok) => server.listen(PORT, '127.0.0.1', () => ok(server)))
}

const results = []
function check(name, ok, detail) {
  results.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

async function main() {
  const server = await serve()
  const browser = await chromium.launch({
    executablePath: process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
    env: { ...process.env, LD_LIBRARY_PATH: `/workspace/work/chromedeps/root/usr/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH || ''}` },
  })
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'ko-KR', timezoneId: 'Asia/Seoul' })
    await context.addInitScript(() => {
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
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await page.goto(`http://127.0.0.1:${PORT}${BASE}`, { waitUntil: 'load', timeout: 120000 })
    await page.waitForFunction(() => window.rhwpStudio?.automation?.isEnabled('file:save') === true, { timeout: 120000 })
    await page.waitForTimeout(1200)

    // 1) 문서를 고친다 — 임시저장(유휴 10초)이 돌게
    const box = await page.locator('#scroll-content canvas').first().boundingBox()
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.2)
    await page.waitForTimeout(300)
    await page.keyboard.insertText('임시저장 확인용 문장')
    await page.waitForTimeout(300)
    check('편집기가 문서를 고친 상태', await page.evaluate(() => window.rhwpStudio.host.state().dirty) === true)

    let drafts = []
    for (let i = 0; i < 16; i += 1) {
      await page.waitForTimeout(1000)
      drafts = await page.evaluate(() => window.rhwpStudio.host.autosave.drafts())
      if (drafts && drafts.length > 0) break
    }
    check(
      '10~15초 안에 이 기기에 임시저장이 남는다',
      drafts.length > 0,
      drafts.length ? `${drafts[0].fileName} ${drafts[0].byteLength}B` : '없음',
    )

    // 2) 드라이브 시트(로그인 뒤)에서 '마지막 작업 이어쓰기'
    await page.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
    await page.waitForSelector('.hwp-sheet:visible', { timeout: 15000 })
    const loggedIn = await page.evaluate(() => Boolean(document.querySelector('.hwp-drive')))
    if (!loggedIn) {
      await page.locator('.hwp-sheet:visible input[name="id"]').fill('test')
      await page.locator('.hwp-sheet:visible input[name="pw"]').fill('test2026')
      await page.locator('.hwp-sheet:visible button', { hasText: '로그인' }).first().click()
      await page.waitForSelector('.hwp-drive', { timeout: 60000 })
    }
    await page.waitForSelector('.hwp-resume__item', { timeout: 30000 }).catch(() => {})
    const resumeText = await page.locator('.hwp-sheet:visible .hwp-resume').innerText().catch(() => '')
    check('드라이브 시트에 마지막 작업 이어쓰기가 뜬다', /마지막 작업 이어쓰기/.test(resumeText), resumeText.replace(/\s+/g, ' ').slice(0, 120))

    // 3) 눌러서 이어서 연다
    await page.locator('.hwp-sheet:visible .hwp-resume__item').first().click()
    await page.waitForTimeout(800)
    if (await page.locator('.hwp-sheet:visible button', { hasText: '저장하지 않고 열기' }).count()) {
      await page.locator('.hwp-sheet:visible button', { hasText: '저장하지 않고 열기' }).first().click()
    }
    await page.waitForTimeout(3000)
    const resumed = await page.evaluate(() => ({ title: document.title, fileName: window.rhwpStudio.host.state().fileName }))
    check('복구본을 이어서 연다', /복구/.test(resumed.fileName || resumed.title), JSON.stringify(resumed))

    // 4) 로그아웃하면 임시저장이 지워진다
    await page.evaluate(() => window.rhwpStudio.host.autosave.drafts().then((d) => d.length))
    await page.locator('#hwp-file-bar .hwp-file-bar__account').click()
    await page.waitForSelector('.hwp-sheet:visible', { timeout: 15000 })
    await page.locator('.hwp-sheet button', { hasText: '로그아웃' }).first().click()
    await page.waitForTimeout(2500)
    const after = await page.evaluate(() => window.rhwpStudio.host.autosave.drafts().then((d) => d.length))
    check('로그아웃하면 이 기기의 임시저장이 지워진다', after === 0, `남은 복구본 ${after}개`)

    check('페이지 오류 없음', errors.length === 0, errors.slice(0, 2).join(' | '))
  } finally {
    await browser.close()
    server.close()
    const failed = results.filter((item) => !item.ok)
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
    if (failed.length) process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
