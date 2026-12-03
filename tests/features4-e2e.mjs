/**
 * 추가 4종 검사 — ① 드라이브 목록의 .docx ② 문서 상태 배지 ③ Word(.docx) 내보내기 ④ 스파크 AI.
 *
 *   node tests/features4-e2e.mjs
 *
 * 문서함은 tests/mock-gas.mjs(로컬 가짜 서버)를 쓰고, AI 호출은 가짜 응답으로 가로채
 * 키 입력 → 글 불러오기 → 교정 → 결과 → 커서 삽입까지 화면에서 끝까지 돌린다.
 */
import { createServer } from 'node:http'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import mammoth from 'mammoth'
import JSZip from 'jszip'
import { startMockDrive } from './mock-gas.mjs'

const APP = resolve(new URL('..', import.meta.url).pathname)
const DIST = join(APP, 'dist')
const BASE = '/hwp-web/'
const PORT = Number(process.env.PORT || 8798)
const OUT = join(APP, 'artifacts', 'features4')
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

const checks = []
function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

async function main() {
  await mkdir(OUT, { recursive: true })
  const server = await serve()
  const mock = await startMockDrive({ port: 8799 })
  const browser = await chromium.launch({
    executablePath: process.env.CHROME || `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
    env: { ...process.env, LD_LIBRARY_PATH: `/workspace/work/chromedeps/root/usr/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH || ''}` },
  })
  const pageErrors = []
  let aiRequestBody = null
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 2,
      acceptDownloads: true,
      locale: 'ko-KR',
      timezoneId: 'Asia/Seoul',
    })
    await context.addInitScript(
      ([endpoint]) => {
        try {
          localStorage.setItem('hwp-web:drive:endpoint', endpoint)
        } catch {
          /* ignore */
        }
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
      },
      [mock.url],
    )
    // AI 서비스는 가짜로 답한다(진짜 키를 쓰지 않는다).
    await context.route('https://generativelanguage.googleapis.com/**', async (route) => {
      aiRequestBody = route.request().postData()
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ candidates: [{ content: { parts: [{ text: '교정된 본문입니다.\n둘째 줄입니다.' }] } }] }),
      })
    })

    const page = await context.newPage()
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    await page.goto(`http://127.0.0.1:${PORT}${BASE}`, { waitUntil: 'load', timeout: 120000 })
    await page.waitForSelector('#hwp-file-bar', { timeout: 60000 })
    await page.waitForFunction(() => window.rhwpStudio?.host && window.rhwpStudio?.automation?.isEnabled('file:save') === true, { timeout: 120000 })

    const sheetText = () => page.locator('.hwp-sheet').innerText().catch(() => '')
    const closeSheet = async () => {
      const close = page.locator('.hwp-sheet__close')
      if (await close.count()) await close.first().click().catch(() => {})
    }
    const rowByName = (name) =>
      page.locator('.hwp-sheet .hwp-file').filter({ has: page.locator('.hwp-file__name', { hasText: name }) }).first()

    // ── 로그인 → 공용폴더 ────────────────────────────────
    await page.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
    await page.waitForSelector('.hwp-sheet input[name="id"]', { timeout: 20000 })
    await page.fill('.hwp-sheet input[name="id"]', 'test')
    await page.fill('.hwp-sheet input[name="pw"]', 'test1234')
    await page.locator('.hwp-sheet button.hwp-btn--primary').click()
    await page.waitForSelector('.hwp-sheet .hwp-file', { timeout: 30000 })
    await rowByName('공용폴더').locator('.hwp-file__open').click()
    await page.waitForFunction(
      () => [...document.querySelectorAll('.hwp-sheet .hwp-file__name')].some((n) => /\.docx$/i.test(n.textContent || '')),
      { timeout: 30000 },
    )

    // ── ① 드라이브 목록에 .docx ──────────────────────────
    const docxRow = page
      .locator('.hwp-sheet .hwp-file')
      .filter({ has: page.locator('.hwp-file__name', { hasText: /\.docx$/i }) })
      .first()
    const docxName = (await docxRow.locator('.hwp-file__name').innerText()).trim()
    check('드라이브 목록에 Word(.docx) 문서가 보인다', /\.docx$/i.test(docxName), docxName)
    const icon = await docxRow.locator('.hwp-file__icon').innerText()
    check('.docx 줄은 Word 아이콘으로 보인다', icon.trim() === '📘', icon)

    // ── ② 문서 상태 배지 ─────────────────────────────────
    const badge = docxRow.locator('.hwp-badge')
    check('문서 줄에 상태 배지가 있다(처음엔 “상태”)', (await badge.count()) === 1 && (await badge.innerText()).trim() === '상태')
    await badge.click()
    await page.waitForFunction(() => {
      const row = [...document.querySelectorAll('.hwp-sheet .hwp-file')].find((node) => /\.docx/i.test((node.querySelector('.hwp-file__name') || {}).textContent || ''))
      const chip = row && row.querySelector('.hwp-badge')
      return chip && chip.textContent.trim() === '작성중'
    }, { timeout: 15000 })
    const draftState = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.hwp-sheet .hwp-file')].find((node) => /\.docx/i.test((node.querySelector('.hwp-file__name') || {}).textContent || ''))
      const chip = row && row.querySelector('.hwp-badge')
      return { text: chip.textContent.trim(), cls: chip.className }
    })
    check('배지를 한 번 누르면 작성중(1클릭)', draftState.text === '작성중' && draftState.cls.includes('hwp-badge--draft'), draftState.cls)
    const serverEntry = [...mock.statuses.values()][0]
    check('상태가 서버에 저장된다', serverEntry && serverEntry.status === 'draft', JSON.stringify(serverEntry))

    await page.locator('.hwp-sheet .hwp-file').filter({ has: page.locator('.hwp-file__name', { hasText: /\.docx$/i }) }).first().locator('.hwp-badge').click()
    await page.waitForFunction(() => {
      const row = [...document.querySelectorAll('.hwp-sheet .hwp-file')].find((node) => /\.docx/i.test((node.querySelector('.hwp-file__name') || {}).textContent || ''))
      return row && row.querySelector('.hwp-badge')?.textContent.trim() === '검토요청'
    }, { timeout: 15000 })
    check('한 번 더 누르면 검토요청', true)
    await page.screenshot({ path: join(OUT, 'drive-docx-status.png') })

    // ── ③ 드라이브 .docx 열기 → Word 보기 ────────────────
    await docxRow.locator('.hwp-file__open').click()
    await page.waitForSelector('.hwp-docx__page', { timeout: 60000 })
    const viewer = (await page.locator('.hwp-docx__page').innerText()).replace(/\s+/g, ' ').slice(0, 80)
    const importButton = await page.locator('.hwp-sheet button', { hasText: 'HWPX 새 문서로 가져오기' }).count()
    check('드라이브의 .docx 를 누르면 Word 보기로 열린다', viewer.length > 10 && importButton === 1, viewer)
    await page.screenshot({ path: join(OUT, 'drive-docx-viewer.png') })
    await closeSheet()

    // ── HWP 문서를 열어 상단 바 배지·Word 내보내기 ─────────
    await page.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
    await page.waitForSelector('.hwp-sheet .hwp-file', { timeout: 30000 })
    await rowByName('공용폴더').locator('.hwp-file__open').click()
    await page.waitForFunction(
      () => [...document.querySelectorAll('.hwp-sheet .hwp-file__name')].some((n) => /\.hwp$/i.test(n.textContent || '')),
      { timeout: 30000 },
    )
    const hwpRow = page
      .locator('.hwp-sheet .hwp-file')
      .filter({ has: page.locator('.hwp-file__name', { hasText: /\.hwp$/i }) })
      .first()
    const hwpName = (await hwpRow.locator('.hwp-file__name').innerText()).trim()
    await hwpRow.locator('.hwp-file__open').click()
    await page.waitForFunction((name) => document.title.includes(name.replace(/\.hwp$/i, '')), hwpName, { timeout: 90000 })
    await page.waitForTimeout(2000)
    const topBadge = page.locator('#hwp-file-bar .hwp-file-bar__status')
    check('드라이브 문서를 열면 상단 바에 상태 배지가 보인다', await topBadge.isVisible(), await page.title())
    await topBadge.click()
    await page.waitForFunction(() => {
      const chip = document.querySelector('#hwp-file-bar .hwp-file-bar__status')
      return chip && chip.textContent.trim() === '작성중'
    }, { timeout: 15000 })
    check('상단 배지를 눌러 상태를 바꾼다', true)
    await page.screenshot({ path: join(OUT, 'topbar-status.png') })

    // Word(.docx) 저장 — 내려받은 파일을 되읽어 확인
    await page.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await page.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 10000 })
    await page.locator('.hwp-sheet .hwp-menu__item[data-item="docx-save"]').click()
    await page.waitForSelector('.hwp-sheet .hwp-input', { timeout: 10000 })
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 120000 }),
      page.locator('.hwp-sheet button', { hasText: 'Word(.docx) 내려받기' }).click(),
    ])
    const savedPath = join(OUT, 'drive-document.docx')
    await download.saveAs(savedPath)
    const savedBytes = await import('node:fs/promises').then((fs) => fs.readFile(savedPath))
    const zip = await JSZip.loadAsync(savedBytes)
    const xml = await zip.file('word/document.xml').async('string')
    const { value: rawText } = await mammoth.extractRawText({ buffer: savedBytes })
    check('☰ → Word(.docx) 저장이 .docx 파일을 내려받는다', /\.docx$/i.test(download.suggestedFilename()), download.suggestedFilename())
    check('내려받은 .docx 에 본문과 표가 살아 있다',
      rawText.length > 200 && (xml.match(/<w:tbl>/g) || []).length >= 1,
      `${rawText.length}자, 표 ${(xml.match(/<w:tbl>/g) || []).length}개`)
    check('표에 글자가 남아 있다', /알코올|임상전문가|의견/.test(rawText), rawText.replace(/\s+/g, ' ').slice(0, 70))

    // ── 저장 시트에서도 Word(.docx) 로 드라이브에 저장 ─────
    await page.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await page.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 10000 })
    await page.locator('.hwp-sheet .hwp-menu__item[data-item="drive-save"]').click()
    await page.waitForSelector('.hwp-sheet select.hwp-input', { timeout: 15000 })
    const formatOptions = await page.locator('.hwp-sheet select.hwp-input option').allInnerTexts()
    check('드라이브 저장 시트 형식에 Word(.docx) 가 있다', formatOptions.some((t) => /Word \(\.docx\)/.test(t)), formatOptions.join(' / '))
    await page.locator('.hwp-sheet select.hwp-input').selectOption('docx')
    const driveDocxName = `드라이브_워드저장_시험_${Date.now()}`
    await page.fill('.hwp-sheet input.hwp-input', driveDocxName)
    await page.locator('.hwp-sheet button', { hasText: '새 파일로 저장' }).click()
    await page.waitForFunction(
      () => /저장했습니다/.test(document.querySelector('.hwp-sheet')?.textContent || ''),
      { timeout: 120000 },
    )
    const uploadedDocx = [...mock.files.values()].find((f) => f.name === `${driveDocxName}.docx`)
    check('저장 시트의 Word(.docx) 형식으로 드라이브에 올린다', Boolean(uploadedDocx), uploadedDocx ? `${uploadedDocx.name} ${uploadedDocx.bytes.length}B` : 'not found')
    if (uploadedDocx) {
      const zip2 = await JSZip.loadAsync(uploadedDocx.bytes)
      const { value: upText } = await mammoth.extractRawText({ buffer: uploadedDocx.bytes })
      check('드라이브에 올린 .docx 도 본문이 살아 있다', Boolean(zip2.file('word/document.xml')) && upText.length > 100, `${upText.length}자`)
      mock.files.delete(uploadedDocx.id)
    }
    await page.locator('.hwp-sheet button', { hasText: '확인' }).click().catch(() => {})

    // ── ④ 스파크 AI (BYOK) ───────────────────────────────
    await page.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await page.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 10000 })
    await page.locator('.hwp-sheet .hwp-menu__item[data-item="spark-ai"]').click()
    await page.waitForSelector('.hwp-ai', { timeout: 15000 })
    const aiText = (await sheetText()).replace(/\s+/g, ' ')
    check('스파크 AI 시트에 서비스·키·모델·4가지 작업이 있다',
      ['Gemini', 'API 키', '모델 ID', '맞춤법·문맥 교정', '공문·보고서 톤', '영문 번역', '핵심 요약'].every((t) => aiText.includes(t)),
      aiText.slice(0, 160))
    await page.fill('.hwp-ai input[type="password"]', 'test-key-1234')
    await page.locator('.hwp-ai button', { hasText: '설정 저장' }).click()
    const storedKey = await page.evaluate(() => localStorage.getItem('hwp-web:ai:key:gemini'))
    check('API 키는 이 브라우저(localStorage)에만 저장된다', storedKey === 'test-key-1234')
    await page.locator('.hwp-ai button', { hasText: '전체 문서 불러오기' }).click()
    await page.waitForFunction(() => (document.querySelector('.hwp-ai__text')?.value || '').length > 100, { timeout: 20000 })
    const sourceLength = await page.evaluate(() => document.querySelector('.hwp-ai__text').value.length)
    check('전체 문서 글자를 불러온다', sourceLength > 100, `${sourceLength}자`)
    await page.locator('.hwp-ai__task', { hasText: '맞춤법·문맥 교정' }).click()
    await page.waitForFunction(() => (document.querySelector('.hwp-ai__result')?.value || '') === '교정된 본문입니다.\n둘째 줄입니다.', { timeout: 30000 })
    const resultValue = await page.evaluate(() => document.querySelector('.hwp-ai__result').value)
    check('AI 결과가 결과 칸에 나온다', resultValue === '교정된 본문입니다.\n둘째 줄입니다.', resultValue)
    const sentBody = JSON.parse(aiRequestBody || '{}')
    check('요청에 서비스(모델)·지시문·본문이 실린다',
      String(sentBody.systemInstruction?.parts?.[0]?.text || '').includes('교정') &&
      (sentBody.contents?.[0]?.parts?.[0]?.text || '').length > 100,
      `model=${sentBody.contents ? 'ok' : 'none'}`)
    await page.screenshot({ path: join(OUT, 'spark-ai-sheet.png') })

    await page.locator('.hwp-ai button', { hasText: '커서 위치에 삽입' }).click()
    await page.waitForFunction(
      () => /AI 결과를 커서 위치에 넣었습니다|글자를 넣지 못했습니다/.test(
        document.querySelector('#hwp-file-bar .hwp-file-bar__message')?.textContent || '',
      ),
      { timeout: 20000 },
    )
    const insertMessage = await page.locator('#hwp-file-bar .hwp-file-bar__message').innerText()
    check('AI 결과를 커서 위치에 삽입한다', /넣었습니다/.test(insertMessage), insertMessage)
    const docText = await page.evaluate(() => window.rhwpStudio.host.text())
    check('삽입한 결과가 문서 글자에 들어갔다', docText.includes('교정된 본문입니다.') && docText.includes('둘째 줄입니다.'), JSON.stringify(docText.slice(-80)))

    // ── 버전 비교(Diff)의 드라이브 고르기에도 .docx 가 보인다 ──
    const aiClose = page.locator('.hwp-sheet__close')
    if (await aiClose.count()) await aiClose.first().click().catch(() => {})
    await page.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await page.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 10000 })
    await page.locator('.hwp-sheet .hwp-menu__item[data-item="diff"]').click()
    await page.waitForSelector('.hwp-diff', { timeout: 15000 })
    await page.locator('.hwp-diff__row').first().locator('button', { hasText: '드라이브' }).click()
    await page.waitForSelector('.hwp-modal-layer .hwp-drive-pick', { timeout: 20000 })
    // 고르기는 문서함 맨 위에서 시작한다 — 공용폴더로 들어가야 문서가 보인다.
    await page.locator('.hwp-modal-layer .hwp-drive-pick__row', { hasText: '공용폴더' }).first().click()
    await page.waitForTimeout(800)
    await page.waitForFunction(
      () => [...document.querySelectorAll('.hwp-modal-layer .hwp-drive-pick__name')].some((n) => /\.docx$/i.test(n.textContent || '')),
      { timeout: 20000 },
    ).catch(() => {})
    const pickNames = await page.locator('.hwp-modal-layer .hwp-drive-pick__name').allInnerTexts()
    check('버전 비교의 드라이브 고르기에도 .docx 가 보인다', pickNames.some((n) => /\.docx$/i.test(n)), pickNames.join(' / ').slice(0, 80))
    // 그 .docx 를 실제로 골라 현재 문서와 비교한다(Word 글자 추출 경로 확인)
    await page.locator('.hwp-modal-layer .hwp-drive-pick__row', { hasText: /연구계획서_초안\.docx/ }).first().click()
    await page.waitForSelector('.hwp-modal-layer', { state: 'detached', timeout: 30000 }).catch(() => {})
    await page.locator('.hwp-diff__row').nth(1).locator('button', { hasText: '현재 문서' }).click()
    await page.locator('.hwp-diff button', { hasText: '비교하기' }).click()
    await page.waitForFunction(
      () => /추가 \d+줄|두 문서의 글자가 같습니다|비교하지 못했습니다/.test(
        document.querySelector('.hwp-diff__status')?.textContent || '',
      ),
      { timeout: 60000 },
    )
    const diffStatus = await page.locator('.hwp-diff__status').innerText()
    check('고른 .docx 와 현재 문서를 실제로 비교한다', /추가|같습니다|삭제/.test(diffStatus) && !/못했습니다/.test(diffStatus), diffStatus)
    await page.locator('.hwp-sheet__close').first().click().catch(() => {})

    check('페이지 오류 없음', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '))
    void existsSync
    await context.close()

    // ── 휴대폰 390×844: 목록 배지·새 메뉴·AI 시트 ─────────────────
    const phoneContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: 'ko-KR',
      timezoneId: 'Asia/Seoul',
    })
    await phoneContext.addInitScript(
      ([endpoint]) => {
        try {
          localStorage.setItem('hwp-web:drive:endpoint', endpoint)
        } catch {
          /* ignore */
        }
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
      },
      [mock.url],
    )
    const phone = await phoneContext.newPage()
    phone.on('pageerror', (error) => pageErrors.push(`phone: ${error}`))
    await phone.goto(`http://127.0.0.1:${PORT}${BASE}`, { waitUntil: 'load', timeout: 120000 })
    await phone.waitForSelector('#hwp-file-bar', { timeout: 60000 })
    await phone.waitForFunction(() => window.rhwpStudio?.host && window.rhwpStudio?.automation?.isEnabled('file:save') === true, { timeout: 120000 })
    await phone.locator('#hwp-file-bar button[data-cmd="drive:open"]').click()
    await phone.waitForSelector('.hwp-sheet input[name="id"]', { timeout: 20000 })
    await phone.fill('.hwp-sheet input[name="id"]', 'test')
    await phone.fill('.hwp-sheet input[name="pw"]', 'test1234')
    await phone.locator('.hwp-sheet button.hwp-btn--primary').click()
    await phone.waitForSelector('.hwp-sheet .hwp-file', { timeout: 30000 })
    await phone.locator('.hwp-sheet .hwp-file').filter({ has: phone.locator('.hwp-file__name', { hasText: '공용폴더' }) }).first().locator('.hwp-file__open').click()
    await phone.waitForFunction(
      () => [...document.querySelectorAll('.hwp-sheet .hwp-file__name')].some((n) => /\.docx$/i.test(n.textContent || '')),
      { timeout: 30000 },
    )
    const phoneApi = await phone.evaluate(() => ({
      name: [...document.querySelectorAll('.hwp-sheet .hwp-file')]
        .find((row) => /\.docx/i.test(row.textContent || ''))
        ?.querySelector('.hwp-file__name')?.textContent.trim() || '',
      badgeCount: document.querySelectorAll('.hwp-sheet .hwp-badge').length,
      sheetWidth: document.querySelector('.hwp-sheet')?.getBoundingClientRect().width || 0,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    }))
    check('휴대폰: 문서함 목록에 .docx 와 상태 배지가 보인다', phoneApi.name.endsWith('.docx') && phoneApi.badgeCount >= 2, JSON.stringify(phoneApi))
    const phoneBadge = phone
      .locator('.hwp-sheet .hwp-file')
      .filter({ has: phone.locator('.hwp-file__name', { hasText: /\.docx$/i }) })
      .first()
      .locator('.hwp-badge')
    const beforeBadge = (await phoneBadge.innerText()).trim()
    await phoneBadge.click()
    await phone.waitForTimeout(1500)
    const afterBadge = (await phoneBadge.innerText()).trim()
    check('휴대폰: 배지를 터치해 상태를 바꾼다', beforeBadge !== afterBadge, `${beforeBadge} → ${afterBadge}`)
    await phone.screenshot({ path: join(OUT, 'phone-drive-badges.png') })
    await phone.locator('.hwp-sheet__close').click()

    await phone.locator('#hwp-file-bar .hwp-file-bar__menu').click()
    await phone.waitForSelector('.hwp-sheet .hwp-menu', { timeout: 10000 })
    const phoneMenu = (await phone.locator('.hwp-sheet').innerText()).replace(/\s+/g, ' ')
    check('휴대폰 ☰ 시트에 Word(.docx) 저장·스파크 AI 가 있다',
      phoneMenu.includes('Word(.docx) 저장') && phoneMenu.includes('스파크 AI'), phoneMenu.slice(0, 120))
    await phone.locator('.hwp-sheet .hwp-menu__item[data-item="spark-ai"]').click()
    await phone.waitForSelector('.hwp-ai', { timeout: 15000 })
    const phoneAi = await phone.evaluate(() => ({
      width: document.querySelector('.hwp-sheet')?.getBoundingClientRect().width || 0,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
      tasks: document.querySelectorAll('.hwp-ai__task').length,
      columns: getComputedStyle(document.querySelector('.hwp-ai__tasks')).gridTemplateColumns.split(' ').length,
    }))
    check('휴대폰: 스파크 AI 시트가 화면 안에 들어온다(가로 넘침 없음)',
      phoneAi.width <= 390 && phoneAi.overflow <= 0 && phoneAi.tasks === 4, JSON.stringify(phoneAi))
    await phone.screenshot({ path: join(OUT, 'phone-spark-ai.png') })
    await phoneContext.close()
  } finally {
    await browser.close()
    server.close()
    mock.server.close()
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
