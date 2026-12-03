/**
 * Local end-to-end check of the built static site.
 *
 * Serves ./dist at /hwp-web/ (the way GitHub Pages does), then drives headless Chromium over
 * the tablet and desktop viewports: open a real HWP file through the editor's own file input,
 * check the built file bar, edit text, save as HWP/HWPX through the download fallback the iPad
 * also uses, and re-open the saved bytes. Console errors and page errors fail the run.
 *
 *   node tests/local-e2e.mjs [--headful]
 */
import { createServer } from 'node:http'
import { readFile, stat, writeFile, mkdir } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const APP = resolve(new URL('..', import.meta.url).pathname)
const DIST = join(APP, 'dist')
const BASE = '/hwp-web/'
const PORT = Number(process.env.PORT || 8791)
// set BASE_URL to run the same checks against the deployed site (e.g. https://beanalogue.github.io/hwp-web/)
const REMOTE = process.env.BASE_URL ? process.env.BASE_URL.replace(/\/?$/, '/') : null
const OUT = join(APP, 'artifacts')
const SAMPLE = process.env.SAMPLE || '/workspace/documents/lim-alcohol-cp/임상전문가_자문의견서_권찬영.hwp'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
}

function serve() {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
      let path = decodeURIComponent(url.pathname)
      if (!path.startsWith(BASE)) {
        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end('not found (expected /hwp-web/)')
        return
      }
      let rel = path.slice(BASE.length)
      if (rel === '' || rel.endsWith('/')) rel += 'index.html'
      const file = join(DIST, rel)
      if (!file.startsWith(DIST)) throw new Error('path escape')
      const info = await stat(file)
      if (info.isDirectory()) throw new Error('directory')
      res.writeHead(200, {
        'content-type': MIME[extname(file)] || 'application/octet-stream',
        'content-length': info.size,
        'cache-control': 'no-store',
      })
      createReadStream(file).pipe(res)
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
    }
  })
  return new Promise((ok) => server.listen(PORT, '127.0.0.1', () => ok(server)))
}

const report = { checks: [], errors: [], downloads: [], screenshots: [] }
function check(name, ok, detail) {
  report.checks.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

async function dismissFontDialog(page) {
  // first run asks whether to detect local fonts; a browser without font enumeration
  // continues with fallback fonts (the same answer an iPad gives)
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const webBtn = page.locator('.modal-overlay:visible button', { hasText: '대체 글꼴로 보기' })
    if ((await webBtn.count()) > 0) {
      await webBtn.first().click({ timeout: 5000 }).catch(() => {})
      await page.waitForTimeout(600)
      return true
    }
    const anyDialog = await page.locator('.modal-overlay:visible').count()
    if (anyDialog === 0) return false
    await page.waitForTimeout(300)
  }
  return false
}

async function saveViaBar(page, commandId, outPath) {
  const downloadPromise = page.waitForEvent('download', { timeout: 90000 }).catch(() => null)
  await page.locator(`#hwp-file-bar button[data-cmd="${commandId}"]`).click()
  for (let i = 0; i < 60; i += 1) {
    await page.waitForTimeout(500)
    const confirm = page.locator('.modal-overlay .dialog-btn-primary:visible').last()
    if (await confirm.count()) {
      await confirm.click({ timeout: 5000 }).catch(() => {})
      continue
    }
    const state = await page.evaluate(() => ({ dialogs: document.querySelectorAll('.modal-overlay').length }))
    if (state.dialogs === 0 && i > 1) break
  }
  const download = await downloadPromise
  if (!download) return null
  await download.saveAs(outPath)
  return download
}

async function main() {
  await mkdir(OUT, { recursive: true })
  const server = REMOTE ? null : await serve()
  const pageUrl = REMOTE || `http://127.0.0.1:${PORT}${BASE}`
  const browser = await chromium.launch({
    executablePath: process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
    headless: !process.argv.includes('--headful'),
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
    env: {
      ...process.env,
      LD_LIBRARY_PATH: `/workspace/work/chromedeps/root/usr/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH || ''}`,
    },
  })

  try {
    const initScript = () => {
      // @ts-ignore
      delete window.showOpenFilePicker
      // @ts-ignore
      delete window.showSaveFilePicker
      // first-run "로컬 글꼴 감지" prompt: answer it the way a browser without font
      // enumeration (an iPad) would — continue with the bundled web fonts
      const answer = () => {
        for (const overlay of document.querySelectorAll('.modal-overlay')) {
          const web = [...overlay.querySelectorAll('button')].find((b) =>
            (b.textContent || '').includes('대체 글꼴로 보기'),
          )
          if (web && !web.dataset.hwpAuto) {
            web.dataset.hwpAuto = '1'
            web.click()
          }
        }
      }
      const start = () =>
        new MutationObserver(answer).observe(document.documentElement, {
          childList: true,
          subtree: true,
        })
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true })
      } else {
        start()
      }
    }
    const newContext = async (viewport, extra = {}) => {
      const context = await browser.newContext({
        viewport,
        deviceScaleFactor: 2,
        acceptDownloads: true,
        locale: 'ko-KR',
        timezoneId: 'Asia/Seoul',
        ...extra,
      })
      await context.addInitScript(initScript)
      return context
    }
    const context = await newContext({ width: 1024, height: 768 })

    const page = await context.newPage()
    const consoleErrors = []
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))
    page.on('download', (download) => report.downloads.push(download))

    const started = Date.now()
    await page.goto(pageUrl, { waitUntil: 'load', timeout: 120000 })
    await page.waitForSelector('#hwp-file-bar', { timeout: 60000 })
    check('상단 파일 바가 그려진다', true, `${Date.now() - started}ms`)
    const barText = await page.locator('#hwp-file-bar').innerText()
    check(
      '파일 바 버튼: 새 문서·열기·저장·HWP 저장·HWPX 저장',
      ['새 문서', '열기', '저장', 'HWP 저장', 'HWPX 저장'].every((label) => barText.includes(label)),
      barText.replace(/\s+/g, ' '),
    )

    // the editor's engine (WASM) must be up before a document can load
    await page.waitForFunction(
      () => window.rhwpStudio && window.rhwpStudio.automation && window.rhwpStudio.automation.listCommands().length > 0,
      { timeout: 120000 },
    )
    // the blank document must be up before a file can replace it (the editor ignores an
    // open request that arrives mid-boot). The status bar's page counter is static markup, so
    // readiness comes from the registry: 저장 is enabled only once a document is loaded.
    await page.waitForFunction(
      () => window.rhwpStudio?.automation?.isEnabled('file:save') === true,
      { timeout: 120000 },
    )
    check('편집기 자동화 표면(커맨드 레지스트리) 준비', true)

    // ── 새 문서: 버튼은 서식 시트를 열고, '빈 문서'를 고르면 빈 문서가 뜬다 ──
    await page.locator('#hwp-file-bar button[data-cmd="file:new-doc"]').click()
    await page.waitForSelector('.hwp-sheet:visible .hwp-template', { timeout: 15000 })
    const templateLabels = await page.locator('.hwp-sheet:visible .hwp-template__label').allInnerTexts()
    check(
      '새 문서 시트에 빈 문서·연구실 서식이 있다',
      templateLabels.length >= 4 && templateLabels[0].includes('빈 문서'),
      templateLabels.join(' / '),
    )
    await page.locator('.hwp-sheet:visible .hwp-template', { hasText: '빈 문서' }).first().click()
    await page.waitForTimeout(2000)

    // ── 연구실 서식으로 시작 ──
    await page.locator('#hwp-file-bar button[data-cmd="file:new-doc"]').click()
    await page.waitForSelector('.hwp-sheet:visible .hwp-template', { timeout: 15000 })
    await page.locator('.hwp-sheet:visible .hwp-template', { hasText: '회의록' }).first().click()
    await page.waitForFunction(() => document.title.includes('회의록'), { timeout: 30000 }).catch(() => {})
    await page.waitForTimeout(2500)
    check('회의록 서식으로 새 문서가 열린다', (await page.title()).includes('회의록'), await page.title())
    await page.locator('#hwp-file-bar button[data-cmd="file:new-doc"]').click()
    await page.waitForSelector('.hwp-sheet:visible .hwp-template', { timeout: 15000 })
    await page.locator('.hwp-sheet:visible .hwp-template', { hasText: '빈 문서' }).first().click()
    await page.waitForTimeout(1500)
    check('새 문서 버튼 → 빈 문서', (await page.title()).startsWith('새 문서'), await page.title())
    await page.screenshot({ path: join(OUT, 'tablet-01-empty.png'), fullPage: false })

    // ── open a real HWP through the editor's file input ──
    await page.setInputFiles('#file-input', SAMPLE)
    await dismissFontDialog(page)
    await page.waitForFunction(
      () => {
        const bar = document.getElementById('status-bar')
        return bar && /\d+\s*\/\s*\d+/.test(bar.textContent || '')
      },
      { timeout: 120000 },
    )
    await page.waitForTimeout(2500)
    await dismissFontDialog(page)
    const status = (await page.locator('#status-bar').innerText()).replace(/\s+/g, ' ')
    check('실제 HWP 파일 열림', /쪽/.test(status) || /\d/.test(status), status.slice(0, 160))

    const canvases = await page.locator('#scroll-content canvas').count()
    if (canvases === 0) {
      const dom = await page.evaluate(() => {
        const content = document.getElementById('scroll-content')
        return {
          html: content ? content.innerHTML.slice(0, 400) : 'no #scroll-content',
          canvases: document.querySelectorAll('canvas').length,
          ids: [...document.querySelectorAll('canvas')].slice(0, 4).map((c) => c.id || c.className),
        }
      })
      check('캔버스 DOM 구조', false, JSON.stringify(dom))
    }
    const pixels = await page.evaluate(() => {
      const canvas = document.querySelector('#scroll-content canvas')
      if (!canvas) return null
      const ctx = canvas.getContext('2d')
      if (!ctx) return { drawn: false }
      const { data } = ctx.getImageData(0, 0, Math.min(400, canvas.width), Math.min(400, canvas.height))
      let nonWhite = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 240 || data[i + 1] < 240 || data[i + 2] < 240) nonWhite += 1
      }
      return { drawn: nonWhite > 200, nonWhite, w: canvas.width, h: canvas.height }
    })
    check('본문 캔버스가 실제로 그려졌다', canvases > 0 && pixels && pixels.drawn, `canvas ${canvases}개, 픽셀 ${JSON.stringify(pixels)}`)
    const title = await page.title()
    check('문서 제목 표시', /자문의견서/.test(title), title)
    await page.screenshot({ path: join(OUT, 'tablet-02-opened.png') })
    report.screenshots.push('tablet-01-empty.png', 'tablet-02-opened.png')

    // ── edit: click into the body text and type ──
    const undoBefore = await page.evaluate(() => window.rhwpStudio.automation.isEnabled('edit:undo'))
    const box = await page.locator('#scroll-content canvas').first().boundingBox()
    const viewport = page.viewportSize()
    const clickX = box.x + box.width * 0.35
    const clickY = Math.min(box.y + box.height * 0.55, viewport.height - 100)
    const before = await page.locator('#scroll-content canvas').first().screenshot()
    await page.mouse.click(clickX, clickY)
    await page.waitForTimeout(400)
    await page.keyboard.type('웹편집테스트')
    await page.waitForTimeout(1000)
    const after = await page.locator('#scroll-content canvas').first().screenshot()
    const undoAfter = await page.evaluate(() => window.rhwpStudio.automation.isEnabled('edit:undo'))
    check(
      '본문에 글자를 입력하면 문서가 바뀐다(되돌리기 활성화 + 화면 변화)',
      undoBefore === false && undoAfter === true && Buffer.compare(before, after) !== 0,
      `undo ${undoBefore}→${undoAfter}, 화면 ${Buffer.compare(before, after) !== 0 ? '변함' : '그대로'}`,
    )
    await page.screenshot({ path: join(OUT, 'tablet-03-edited.png') })
    report.screenshots.push('tablet-03-edited.png')

    // ── save as HWP through the download fallback ──
    {
      const download = await saveViaBar(page, 'file:save-as-hwp', join(OUT, 'saved.hwp'))
      const target = join(OUT, 'saved.hwp')
      if (download) {
        const info = await stat(target)
        const head = await readFile(target)
        check(
          'HWP 저장 → .hwp 다운로드',
          info.size > 1000 &&
            head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0,
          `${download.suggestedFilename()} ${info.size} bytes, sig=${head.subarray(0, 8).toString('latin1')}`,
        )
      } else {
        check('HWP 저장 → .hwp 다운로드', false, 'download 이벤트 없음')
      }
    }
    await page.screenshot({ path: join(OUT, 'tablet-04-saved.png') })
    report.screenshots.push('tablet-04-saved.png')

    // ── save as HWPX ──
    {
      const download = await saveViaBar(page, 'file:save-as-hwpx', join(OUT, 'saved.hwpx'))
      const target = join(OUT, 'saved.hwpx')
      if (download) {
        const info = await stat(target)
        const head = await readFile(target)
        check(
          'HWPX 저장 → .hwpx 다운로드(zip)',
          info.size > 1000 && head[0] === 0x50 && head[1] === 0x4b,
          `${download.suggestedFilename()} ${info.size} bytes, sig=${head.subarray(0, 2).toString('latin1')}`,
        )
      } else {
        check('HWPX 저장 → .hwpx 다운로드(zip)', false, 'download 이벤트 없음')
      }
    }

    // ── open the saved HWPX too ──
    await page.setInputFiles('#file-input', join(OUT, 'saved.hwpx'))
    await page.waitForFunction(() => document.title.includes('saved'), { timeout: 60000 }).catch(() => {})
    await page.waitForTimeout(3000)
    const hwpxStatus = (await page.locator('#status-bar').innerText()).replace(/\s+/g, ' ')
    check('저장한 HWPX 다시 열기', /3\s*\/\s*3/.test(hwpxStatus) || hwpxStatus.includes('saved.hwpx'), hwpxStatus.slice(0, 120))

    // ── re-open the saved HWP: the bytes we wrote are readable by the same engine ──
    await page.setInputFiles('#file-input', join(OUT, 'saved.hwp'))
    await page
      .waitForFunction(
        () => document.querySelectorAll('#scroll-content canvas').length > 0,
        { timeout: 30000 },
      )
      .catch(() => {})
    await dismissFontDialog(page)
    await page.waitForTimeout(3000)
    const reopened = await page.evaluate(() => {
      const canvas = document.querySelector('#scroll-content canvas')
      if (!canvas) return null
      const ctx = canvas.getContext('2d')
      const { data } = ctx.getImageData(0, 0, Math.min(400, canvas.width), Math.min(400, canvas.height))
      let nonWhite = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] < 240 || data[i + 1] < 240 || data[i + 2] < 240) nonWhite += 1
      }
      return { nonWhite }
    })
    check('저장한 HWP를 다시 열어 렌더링', reopened && reopened.nonWhite > 200, JSON.stringify(reopened))
    const savedTitle = await page.title()
    check('다시 연 문서의 제목', /saved/.test(savedTitle) || /\.hwp/.test(savedTitle), savedTitle)
    await page.screenshot({ path: join(OUT, 'tablet-05-reopened.png') })
    report.screenshots.push('tablet-05-reopened.png')

    // ── phone viewport (its own context: a second device with no local drafts) ──
    await page.close()
    const phoneContext = await newContext({ width: 390, height: 844 }, { hasTouch: true, isMobile: true })
    const phone = await phoneContext.newPage()
    phone.on('pageerror', (error) => consoleErrors.push(`phone pageerror: ${error.message}`))
    phone.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(`phone: ${message.text()}`)
    })
    await phone.goto(pageUrl, { waitUntil: 'load', timeout: 120000 })
    await phone.waitForSelector('#hwp-file-bar', { timeout: 60000 })
    await phone.waitForFunction(
      () => window.rhwpStudio?.automation?.isEnabled('file:save') === true,
      { timeout: 120000 },
    )
    await phone.setInputFiles('#file-input', SAMPLE)
    await phone.waitForFunction(() => document.title.includes('권찬영'), { timeout: 60000 }).catch(() => {})
    await phone.waitForTimeout(2500)
    const phoneBar = await phone.locator('#hwp-file-bar').boundingBox()
    const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    check('휴대폰 폭에서도 문서가 열린다', (await phone.title()).includes('권찬영'), await phone.title())
    check('휴대폰 폭(390px)에서 파일 바가 화면 안에 있다', phoneBar && phoneBar.width <= 390 + 1, JSON.stringify(phoneBar))
    check('휴대폰 폭에서 가로 스크롤 없음', overflow <= 0, `overflow=${overflow}`)
    await phone.screenshot({ path: join(OUT, 'phone-01-opened.png') })
    report.screenshots.push('phone-01-opened.png')

    // ── desktop viewport ──
    await phone.close()
    const desktopContext = await newContext({ width: 1440, height: 900 })
    const desktop = await desktopContext.newPage()
    await desktop.goto(pageUrl, { waitUntil: 'load', timeout: 120000 })
    await desktop.waitForSelector('#hwp-file-bar', { timeout: 60000 })
    await desktop.waitForFunction(
      () => window.rhwpStudio?.automation?.isEnabled('file:save') === true,
      { timeout: 120000 },
    )
    await desktop.setInputFiles('#file-input', SAMPLE)
    await desktop.waitForFunction(() => document.title.includes('권찬영'), { timeout: 60000 }).catch(() => {})
    await desktop.waitForTimeout(2500)
    await desktop.screenshot({ path: join(OUT, 'desktop-01-opened.png') })
    report.screenshots.push('desktop-01-opened.png')

    const relevant = consoleErrors.filter(
      (text) => !/favicon|Download the React DevTools|web-font|net::ERR_/i.test(text),
    )
    report.errors = relevant
    check('콘솔 에러 없음', relevant.length === 0, relevant.slice(0, 5).join(' | '))
  } finally {
    await browser.close()
    server?.close()
    await writeFile(join(OUT, 'report.json'), JSON.stringify(report.checks, null, 2))
    const failed = report.checks.filter((c) => !c.ok)
    console.log(`\n${report.checks.length - failed.length}/${report.checks.length} checks passed`)
    if (failed.length) process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
