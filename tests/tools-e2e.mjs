/**
 * 4~6번 기능 E2E — Word(.docx) 보기·가져오기, 버전 비교(Diff), 도장·직인.
 *
 * 빌드된 dist/ 를 GitHub Pages 와 같은 /hwp-web/ 아래에 띄우고 헤드리스 Chromium 으로
 * 데스크톱(1440×900)·휴대폰(390×844)에서 실제로 눌러 본다. 스크린샷은 artifacts/ 에 남긴다.
 *
 *   node tests/tools-e2e.mjs
 *   BASE_URL=https://beanalogue.github.io/hwp-web/ node tests/tools-e2e.mjs   # 배포본
 */
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, stat, writeFile, readdir } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const APP = resolve(new URL('..', import.meta.url).pathname)
const DIST = join(APP, 'dist')
const BASE = '/hwp-web/'
const PORT = Number(process.env.PORT || 8792)
const REMOTE = process.env.BASE_URL ? process.env.BASE_URL.replace(/\/?$/, '/') : null
const OUT = join(APP, 'artifacts')
const SAMPLE = process.env.SAMPLE || '/workspace/documents/lim-alcohol-cp/임상전문가_자문의견서_권찬영.hwp'
const DOCX = join(APP, 'tests', 'fixtures', 'docx-sample.docx')
const DOCX_V2 = join(APP, 'tests', 'fixtures', 'docx-sample-v2.docx')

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
  '.hwpx': 'application/hwp+zip',
  '.hwpx ': 'application/hwp+zip',
}

function serve() {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
      const pathName = decodeURIComponent(url.pathname)
      if (!pathName.startsWith(BASE)) {
        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end('not found (expected /hwp-web/)')
        return
      }
      let rel = pathName.slice(BASE.length)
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

const report = { checks: [], errors: [], screenshots: [] }
function check(name, ok, detail) {
  report.checks.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

async function dismissFontDialog(page) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const webBtn = page.locator('.modal-overlay:visible button', { hasText: '대체 글꼴로 보기' })
    if ((await webBtn.count()) > 0) {
      await webBtn.first().click({ timeout: 5000 }).catch(() => {})
      await page.waitForTimeout(600)
      return true
    }
    if ((await page.locator('.modal-overlay:visible').count()) === 0) return false
    await page.waitForTimeout(300)
  }
  return false
}

async function newPage(browser, viewport) {
  const context = await browser.newContext({
    viewport,
    acceptDownloads: true,
    permissions: ['clipboard-read', 'clipboard-write'],
  })
  const page = await context.newPage()
  const errors = []
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return
    const text = msg.text()
    if (/favicon|React DevTools|web-font|net::ERR_|Fontconfig/i.test(text)) return
    errors.push(text)
  })
  page.on('pageerror', (error) => errors.push(String(error)))
  await page.addInitScript(() => {
    // @ts-ignore — 저장 대화상자는 다운로드 폴백으로
    delete window.showOpenFilePicker
    // @ts-ignore
    delete window.showSaveFilePicker
    // 첫 실행 '로컬 글꼴 감지' 질문은 웹폰트로 답한다(아이패드와 같은 선택)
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
    document.addEventListener('DOMContentLoaded', () => {
      answer()
      // 문서를 열 때마다 글꼴 확인 창이 다시 뜬다 — 이 시험은 늘 웹폰트로 답한다
      const timer = setInterval(answer, 350)
      setTimeout(() => clearInterval(timer), 240000)
    })
  })
  page.on('dialog', (dialog) => dialog.dismiss().catch(() => {}))
  return { page, context, errors }
}

async function openApp(page, pageUrl) {
  await page.goto(pageUrl, { waitUntil: 'load', timeout: 120000 })
  await page.waitForSelector('#hwp-file-bar', { timeout: 60000 })
  await page.waitForFunction(
    () => window.rhwpStudio?.automation?.isEnabled('file:save') === true,
    { timeout: 120000 },
  )
  await dismissFontDialog(page)
  await page.waitForTimeout(1800)
}

async function openMenu(page, item) {
  await page.locator('#hwp-file-bar button.hwp-file-bar__menu').click()
  await page.waitForSelector(`.hwp-menu__item[data-item="${item}"]`, { timeout: 10000 })
  await page.locator(`.hwp-menu__item[data-item="${item}"]`).click()
  await page.waitForTimeout(400)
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
  return outPath
}

/** HWPX 는 zip 이다 — 안에 무엇이 들어갔는지 node 로 직접 확인한다. */
function zipEntries(path) {
  const out = execFileSync('python3', [
    '-c',
    `import zipfile,sys
z=zipfile.ZipFile(sys.argv[1])
print('\\n'.join(z.namelist()))`,
    path,
  ])
  return String(out).split('\n').filter(Boolean)
}

function zipText(path, entry) {
  const out = execFileSync('python3', ['-c', `import zipfile,sys
z=zipfile.ZipFile(sys.argv[1])
print(z.read(sys.argv[2]).decode('utf-8','ignore'))`, path, entry])
  return String(out)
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
    // ─── 데스크톱 ───────────────────────────────────────────
    const desktopEnv = await newPage(browser, { width: 1440, height: 900 })
    const page = desktopEnv.page
    await openApp(page, pageUrl)
    const prefix = REMOTE ? 'live' : 'local'

    // 열기 버튼의 파일 선택에서 .docx 를 고르면 문서 보기로 간다(편집기로 밀어 넣지 않는다)
    await page.waitForTimeout(1200)
    const acceptList = await page.evaluate(() => document.getElementById('file-input')?.accept || '')
    await page.setInputFiles('#file-input', DOCX)
    await page.waitForSelector('.hwp-docx__page', { timeout: 60000 })
    const viaOpenButton = (await page.locator('.hwp-docx__page').innerText()).includes('워드 문서 가져오기 시험')
    check('열기 버튼으로 .docx 를 고르면 문서 보기로 간다', viaOpenButton && /\.docx/.test(acceptList), acceptList)
    await page.locator('.hwp-sheet__close').click()
    await page.waitForTimeout(400)

    // ── 6번: 도장·직인 (빈 문서에 찍기) ──
    await openMenu(page, 'signature')
    await page.waitForSelector('.hwp-sign__pad', { timeout: 15000 })
    const signTabs = await page.evaluate(() => [...document.querySelectorAll('.hwp-tabs__tab')].map((t) => t.textContent))
    await page.locator('.hwp-tabs__tab', { hasText: '도장·직인' }).click()
    await page.waitForSelector('.hwp-stamp__preview', { timeout: 15000 })
    check('손서명 시트에서 도장·직인 탭으로 넘어간다', signTabs.join('/') === '손서명/도장·직인', signTabs.join(' / '))
    await page.locator('.hwp-stamp__form input').first().fill('권찬영')
    await page.locator('.hwp-stamp__form input').nth(1).fill('S&R Lab')
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(OUT, `tools-stamp-sheet-${prefix}.png`) })
    report.screenshots.push(`tools-stamp-sheet-${prefix}.png`)

    const sealInk = await page.evaluate(() => {
      const canvas = document.querySelector('.hwp-stamp__preview')
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      let red = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 40 && data[i] > 120 && data[i + 1] < 100) red += 1
      }
      return red
    })
    check('도장 생성기: 이름·소속으로 빨간 도장을 그린다', sealInk > 4000, `red pixels=${sealInk}`)

    await page.locator('.hwp-stamp__make .hwp-btn', { hasText: '문서에 찍기' }).click()
    await page.waitForTimeout(2200)
    const stamped = await page.evaluate(() => ({
      dirty: window.rhwpStudio.host.state().dirty,
      sheetClosed: !document.querySelector('.hwp-sheet-layer:not([hidden])'),
    }))
    check('도장을 문서에 찍으면 시트가 닫히고 문서가 바뀐다', stamped.dirty && stamped.sheetClosed, JSON.stringify(stamped))
    await page.screenshot({ path: join(OUT, `tools-stamp-doc-${prefix}.png`) })
    report.screenshots.push(`tools-stamp-doc-${prefix}.png`)

    // 찍은 도장이 HWPX 저장에도 살아남는지 — 저장 파일 안 그림(BinData)과 다시 열기
    const stampedPath = join(OUT, `stamp-seal-${prefix}.hwpx`)
    const saved = await saveViaBar(page, 'file:save-as-hwpx', stampedPath)
    if (saved) {
      const entries = zipEntries(stampedPath)
      const images = entries.filter((name) => /^BinData\/.*\.(png|jpg|bmp|gif)$/i.test(name))
      check('도장을 찍은 문서를 HWPX로 저장한다', images.length > 0, images.join(', ') || entries.slice(0, 6).join(', '))
      const png = execFileSync('python3', ['-c', `import zipfile,sys
z=zipfile.ZipFile(sys.argv[1])
print(len(z.read(sys.argv[2])))`, stampedPath, images[0]])
      check('저장된 도장 그림이 빈 파일이 아니다', Number(String(png).trim()) > 500, `bytes=${String(png).trim()}`)
    } else {
      check('도장을 찍은 문서를 HWPX로 저장한다', false, 'download 없음')
    }

    // 도장이 HWP 로 저장해도 살아남는지 (HWP5 는 그림을 BinData 에 원본 그대로 둔다)
    const stampedHwpPath = join(OUT, `stamp-seal-${prefix}.hwp`)
    const savedHwp = await saveViaBar(page, 'file:save-as-hwp', stampedHwpPath)
    if (savedHwp) {
      const bytes = await readFile(stampedHwpPath)
      check('도장을 찍은 문서를 HWP로 저장해도 그림이 들어 있다', bytes.includes(Buffer.from([0x89, 0x50, 0x4e, 0x47])), `${bytes.length} bytes`)
    } else {
      check('도장을 찍은 문서를 HWP로 저장해도 그림이 들어 있다', false, 'download 없음')
    }

    // PDF로 저장: 인쇄 조판(SVG)에도 도장 그림이 실리는지.
    // 인쇄 surface(iframe)는 window.print() 직후 사라지므로, 붙는 순간을 지켜보며 세어 둔다.
    await page.evaluate(() => {
      window.__printCapture = { seen: false, images: 0, png: 0, pages: 0 }
      const sample = () => {
        const surface = document.getElementById('rhwp-print-surface')
        if (!surface) return false
        const doc = surface.contentDocument
        if (!doc || !doc.documentElement) return true
        const html = doc.documentElement.innerHTML
        const capture = window.__printCapture
        capture.seen = true
        capture.images = Math.max(capture.images, doc.querySelectorAll('image, img').length)
        capture.png = Math.max(capture.png, (html.match(/data:image\/png/gi) || []).length)
        capture.pages = Math.max(capture.pages, doc.querySelectorAll('svg').length)
        return true
      }
      const timer = setInterval(() => {
        if (sample()) {
          const raf = () => {
            if (sample()) requestAnimationFrame(raf)
          }
          requestAnimationFrame(raf)
          clearInterval(timer)
        }
      }, 20)
      setTimeout(() => clearInterval(timer), 120000)
    })
    await page.locator('#hwp-file-bar button[data-cmd="file:print-to-pdf"]').click()
    await page.waitForSelector('[data-testid="pdf-print-dialog"]', { timeout: 30000 })
    const pdfConfirmButton = page.locator('.dialog-btn-primary')
    if (await pdfConfirmButton.count()) await pdfConfirmButton.last().click().catch(() => {})
    await page.waitForTimeout(5000)
    const printInfo = await page.evaluate(() => window.__printCapture)
    check('PDF로 저장: 인쇄 조판에도 도장 그림이 들어간다', printInfo.seen && printInfo.png > 0 && printInfo.pages > 0, JSON.stringify(printInfo))
    // 인쇄 화면이 남아 있으면 다음 검사가 가려진다 — 페이지를 새로 연다
    await openApp(page, pageUrl)

    // ── 5번: 버전 비교 (Diff) ──
    await page.setInputFiles('#file-input', SAMPLE)
    await page.waitForFunction(() => document.title.includes('권찬영'), { timeout: 60000 }).catch(() => {})
    await page.waitForTimeout(2200)

    await openMenu(page, 'diff')
    await page.waitForSelector('.hwp-diff__row', { timeout: 15000 })
    await page.locator('.hwp-diff__row').nth(0).locator('.hwp-btn', { hasText: '현재 문서' }).click()
    const [sameChooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 15000 }),
      page.locator('.hwp-diff__row').nth(1).locator('.hwp-btn', { hasText: '내 기기' }).click(),
    ])
    await sameChooser.setFiles(SAMPLE)
    await page.waitForTimeout(600)
    await page.locator('.hwp-sheet .hwp-btn', { hasText: '비교하기' }).click()
    await page.waitForSelector('.hwp-diff__same, .d2h-wrapper', { timeout: 60000 })
    const sameText = await page.locator('.hwp-diff__result').innerText()
    check('같은 HWP 문서끼리 비교하면 차이가 없다', /같습니다/.test(sameText), sameText.slice(0, 60).trim())

    // 이번에는 HWP(현재 문서) ↔ Word(.docx) 로 비교
    const [docxChooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 15000 }),
      page.locator('.hwp-diff__row').nth(1).locator('.hwp-btn', { hasText: '내 기기' }).click(),
    ])
    await docxChooser.setFiles(DOCX_V2)
    await page.waitForTimeout(600)
    await page.locator('.hwp-sheet .hwp-btn', { hasText: '비교하기' }).click()
    await page.waitForSelector('.d2h-wrapper', { timeout: 60000 })
    await page.waitForTimeout(600)
    const diffStats = await page.evaluate(() => ({
      added: document.querySelectorAll('.hwp-diff__result .d2h-ins').length,
      removed: document.querySelectorAll('.hwp-diff__result .d2h-del').length,
      status: document.querySelector('.hwp-diff__status')?.textContent || '',
      hasNewSentence: (document.querySelector('.hwp-diff__result')?.textContent || '').includes('이후 판에서 새로 들어간 문장'),
    }))
    check('HWP ↔ Word 문서 비교: 빨강(삭제)·초록(추가) 줄이 나온다', diffStats.added > 0 && diffStats.removed > 0, JSON.stringify({ ...diffStats, hasNewSentence: undefined }))
    check('Word에서 새로 들어간 문장이 초록 줄에 보인다', diffStats.hasNewSentence, diffStats.status)
    await page.screenshot({ path: join(OUT, `tools-diff-desktop-${prefix}.png`) })
    report.screenshots.push(`tools-diff-desktop-${prefix}.png`)
    await page.locator('.hwp-sheet__close').click()
    await page.waitForTimeout(300)

    // ── 4번: Word 문서 보기·가져오기 ──
    await openMenu(page, 'docx')
    await page.setInputFiles('#hwp-docx-input', DOCX)
    await page.waitForSelector('.hwp-docx__page', { timeout: 60000 })
    await page.waitForTimeout(500)
    const view = await page.evaluate(() => ({
      text: document.querySelector('.hwp-docx__page')?.textContent || '',
      tables: document.querySelectorAll('.hwp-docx__page table').length,
      rows: document.querySelectorAll('.hwp-docx__page table tr').length,
      title: document.querySelector('.hwp-docx__name')?.textContent || '',
    }))
    check('Word(.docx)를 문서함 보기 화면으로 연다', view.title.includes('docx-sample') && view.text.includes('워드 문서 가져오기 시험'), view.title)
    check('Word 표를 표로 그린다', view.tables === 1 && view.rows === 3, `tables=${view.tables} rows=${view.rows}`)
    await page.screenshot({ path: join(OUT, `tools-docx-view-${prefix}.png`) })
    report.screenshots.push(`tools-docx-view-${prefix}.png`)

    await page.locator('.hwp-sheet .hwp-btn', { hasText: 'HWPX 새 문서로 가져오기' }).click()
    // 저장 안 한 변경(도장 문서 → 저장했지만 편집 표시) 확인 창이 뜨면 가져오기를 고른다
    const confirmImport = page.locator('.hwp-modal-layer .hwp-btn', { hasText: '가져오기' })
    if (await confirmImport.count()) await confirmImport.first().click()
    await page.waitForFunction(
      () => window.rhwpStudio.host.state().fileName === 'docx-sample.hwpx',
      { timeout: 60000 },
    )
    await page.waitForTimeout(2500)
    const imported = await page.evaluate(() => ({
      text: window.rhwpStudio.host.text(),
      fileName: window.rhwpStudio.host.state().fileName,
      pageCount: window.rhwpStudio.host.state().pageCount,
      sheetClosed: !document.querySelector('.hwp-sheet-layer:not([hidden])'),
    }))
    check('Word 문서를 새 HWPX 문서로 가져온다', imported.fileName === 'docx-sample.hwpx' && imported.text.includes('워드 문서 가져오기 시험'), `${imported.fileName} · ${imported.pageCount}p`)
    check('가져온 문서에 표의 글자가 들어 있다', imported.text.includes('S&R Lab 권찬영'), imported.text.slice(0, 80).replace(/\n/g, ' / '))
    await page.screenshot({ path: join(OUT, `tools-docx-imported-${prefix}.png`) })
    report.screenshots.push(`tools-docx-imported-${prefix}.png`)

    const importedPath = join(OUT, `docx-imported-${prefix}.hwpx`)
    const importedSaved = await saveViaBar(page, 'file:save-as-hwpx', importedPath)
    if (importedSaved) {
      const entries = zipEntries(importedPath)
      const section = entries.find((name) => /section0\.xml$/i.test(name))
      const xml = section ? zipText(importedPath, section) : ''
      check('가져온 문서를 HWPX로 저장하면 표가 표로 남는다', /<hp:tbl[\s>]/.test(xml), `${entries.length} entries`)
    } else {
      check('가져온 문서를 HWPX로 저장하면 표가 표로 남는다', false, 'download 없음')
    }

    report.errors = desktopEnv.errors
    check('데스크톱 콘솔 에러 없음', desktopEnv.errors.length === 0, desktopEnv.errors.slice(0, 3).join(' | '))
    await desktopEnv.context.close()

    // ─── 휴대폰 (390×844) ───────────────────────────────────
    const phoneEnv = await newPage(browser, { width: 390, height: 844 })
    const phone = phoneEnv.page
    await openApp(phone, pageUrl)
    const phonePrefix = REMOTE ? 'live-phone' : 'phone'

    await openMenu(phone, 'stamp')
    await phone.waitForSelector('.hwp-stamp__preview', { timeout: 15000 })
    await phone.locator('.hwp-stamp__form input').first().fill('권찬영')
    await phone.waitForTimeout(500)
    const phoneSheet = await phone.locator('.hwp-sheet').boundingBox()
    const phoneOverflow = await phone.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    check('휴대폰: 도장 시트가 화면 안에 들어온다', phoneSheet && phoneSheet.width <= 390 + 1, JSON.stringify(phoneSheet))
    check('휴대폰: 가로 스크롤 없음', phoneOverflow <= 0, `overflow=${phoneOverflow}`)
    await phone.screenshot({ path: join(OUT, `tools-stamp-${phonePrefix}.png`) })
    report.screenshots.push(`tools-stamp-${phonePrefix}.png`)
    await phone.locator('.hwp-sheet__close').click()

    await openMenu(phone, 'docx')
    await phone.setInputFiles('#hwp-docx-input', DOCX)
    await phone.waitForSelector('.hwp-docx__page', { timeout: 60000 })
    await phone.waitForTimeout(600)
    await phone.screenshot({ path: join(OUT, `tools-docx-${phonePrefix}.png`) })
    report.screenshots.push(`tools-docx-${phonePrefix}.png`)
    check('휴대폰: Word 문서 보기 화면이 열린다', (await phone.locator('.hwp-docx__page').innerText()).includes('워드 문서 가져오기 시험'))
    await phone.locator('.hwp-sheet__close').click()

    await phone.setInputFiles('#file-input', SAMPLE)
    await phone.waitForFunction(() => document.title.includes('권찬영'), { timeout: 60000 }).catch(() => {})
    await phone.waitForTimeout(2200)
    await openMenu(phone, 'diff')
    await phone.waitForSelector('.hwp-diff__row', { timeout: 15000 })
    await phone.locator('.hwp-diff__row').nth(0).locator('.hwp-btn', { hasText: '현재 문서' }).click()
    const [phoneChooser] = await Promise.all([
      phone.waitForEvent('filechooser', { timeout: 15000 }),
      phone.locator('.hwp-diff__row').nth(1).locator('.hwp-btn', { hasText: '내 기기' }).click(),
    ])
    await phoneChooser.setFiles(DOCX_V2)
    await phone.waitForTimeout(500)
    await phone.locator('.hwp-sheet .hwp-btn', { hasText: '비교하기' }).click()
    await phone.waitForSelector('.d2h-wrapper', { timeout: 90000 })
    await phone.waitForTimeout(800)
    const phoneDiff = await phone.evaluate(() => ({
      added: document.querySelectorAll('.hwp-diff__result .d2h-ins').length,
      width: document.querySelector('.hwp-diff__result')?.getBoundingClientRect().width || 0,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      lineByLine: document.querySelectorAll('.hwp-diff__result .d2h-file-side-diff').length === 0,
    }))
    check('휴대폰: 비교 결과가 한 줄 보기로 나온다', phoneDiff.added > 0 && phoneDiff.lineByLine, JSON.stringify(phoneDiff))
    check('휴대폰: 비교 결과가 화면 밖으로 넘치지 않는다', phoneDiff.overflow <= 1, `overflow=${phoneDiff.overflow}`)
    await phone.screenshot({ path: join(OUT, `tools-diff-${phonePrefix}.png`) })
    report.screenshots.push(`tools-diff-${phonePrefix}.png`)

    check('휴대폰 콘솔 에러 없음', phoneEnv.errors.length === 0, phoneEnv.errors.slice(0, 3).join(' | '))
    await phoneEnv.context.close()
  } finally {
    await browser.close()
    server?.close()
    await writeFile(join(OUT, `tools-report-${REMOTE ? 'live' : 'local'}.json`), JSON.stringify(report, null, 2))
    const failed = report.checks.filter((item) => !item.ok)
    console.log(`\n${report.checks.length - failed.length}/${report.checks.length} checks passed`)
    if (failed.length) process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
