/**
 * HWPX → Word(.docx) 내보내기 검사 — 브라우저가 만든 .docx 를 다시 읽어 확인한다.
 *
 *   node tests/docx-export.mjs
 *
 * ① 서식 문서(srlab-gongmun.hwpx)를 편집기에 열어 Word 로 바꾸고, mammoth 로 되읽어
 *    제목·문서번호·수신 줄이 살아 있는지 본다.
 * ② 표가 든 실제 문서(임상전문가 자문의견서)를 HWP 로 열어 HWPX 로 내보낸 뒤 Word 로 바꿔,
 *    표(w:tbl)와 셀 글자가 남았는지 본다.
 */
import { createServer } from 'node:http'
import { stat, writeFile, readFile } from 'node:fs/promises'
import { createReadStream, existsSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import mammoth from 'mammoth'
import JSZip from 'jszip'

const APP = resolve(new URL('..', import.meta.url).pathname)
const DIST = join(APP, 'dist')
const BASE = '/hwp-web/'
const PORT = Number(process.env.PORT || 8797)
const HWP_SAMPLE = process.env.SAMPLE || '/workspace/documents/lim-alcohol-cp/임상전문가_자문의견서_권찬영.hwp'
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

async function inspectDocx(bytes) {
  const zip = await JSZip.loadAsync(bytes)
  const names = Object.keys(zip.files)
  const documentXml = await zip.file('word/document.xml').async('string')
  const { value: text } = await mammoth.extractRawText({ buffer: Buffer.from(bytes) })
  return {
    names,
    xml: documentXml,
    text,
    tables: (documentXml.match(/<w:tbl>/g) || []).length,
    rows: (documentXml.match(/<w:tr[ >]/g) || []).length,
    bold: (documentXml.match(/<w:b\/>/g) || []).length,
  }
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
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      locale: 'ko-KR',
      timezoneId: 'Asia/Seoul',
    })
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
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(String(error)))
    await page.goto(`http://127.0.0.1:${PORT}${BASE}`, { waitUntil: 'load', timeout: 120000 })
    await page.waitForFunction(() => window.rhwpStudio?.automation?.isEnabled('file:save') === true, { timeout: 120000 })

    const openBytes = async (file, name) => {
      const b64 = (await readFile(file)).toString('base64')
      await page.evaluate(async ({ b64: data, name: fileName }) => {
        const binary = atob(data)
        const bytes = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
        window.rhwpStudio.host.openBytes(bytes, fileName, { skipUnsavedGuard: true })
      }, { b64, name })
      await page.waitForFunction(
        (fileName) => window.rhwpStudio.host.state().fileName === fileName,
        name,
        { timeout: 60000 },
      )
      await page.waitForTimeout(600)
    }

    const toDocx = async (title) => {
      const b64 = await page.evaluate(async (titleName) => {
        const module = await import('/hwp-web/shell/docx-export.js')
        const bytes = await module.exportCurrentDocx(window.rhwpStudio.host, { title: titleName })
        let binary = ''
        for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i])
        return btoa(binary)
      }, title)
      return new Uint8Array(Buffer.from(b64, 'base64'))
    }

    // ── ① 서식 문서 ───────────────────────────────────────
    await openBytes(join(APP, 'shell/templates/srlab-gongmun.hwpx'), 'srlab-gongmun.hwpx')
    const template = await toDocx('S&R Lab 공문')
    await writeFile('artifacts/docx-export/srlab-gongmun.docx', Buffer.from(template))
    const a = await inspectDocx(template)
    check('서식 문서: 유효한 .docx(zip) 이고 word/document.xml 있음',
      a.names.includes('word/document.xml') && a.names.includes('[Content_Types].xml'), `${a.names.length}개 항목`)
    check('서식 문서: 본문 글자 살아 있음(S&R Lab 공문·문서번호·수신)',
      a.text.includes('S&R Lab 공문') && a.text.includes('문서번호') && a.text.includes('수신'),
      a.text.replace(/\s+/g, ' ').slice(0, 90))
    check('서식 문서: A4 쪽 크기(11906×16838 twips)',
      a.xml.includes('w:w="11906"') && a.xml.includes('w:h="16838"'))

    // ── ② 표가 든 실제 문서 ───────────────────────────────
    let tableChecked = false
    if (existsSync(HWP_SAMPLE)) {
      await openBytes(HWP_SAMPLE, '임상전문가_자문의견서_권찬영.hwp')
      const table = await toDocx('임상전문가 자문의견서')
      await writeFile('artifacts/docx-export/consult-opinion.docx', Buffer.from(table))
      const b = await inspectDocx(table)
      const sample = b.text.replace(/\s+/g, ' ')
      check('표 문서: w:tbl 표가 Word 표로 옮겨짐', b.tables >= 1 && b.rows >= 2, `tables=${b.tables} rows=${b.rows}`)
      check('표 문서: 표 안 글자가 살아 있음',
        sample.includes('알코올') || sample.includes('임상전문가') || sample.includes('의견'),
        sample.slice(0, 90))
      check('표 문서: 본문 문단 글자 살아 있음', b.text.length > 200, `${b.text.length}자`)
      tableChecked = true
    } else {
      console.log(`SKIP 표 문서 — ${HWP_SAMPLE} 없음`)
    }

    check('페이지 오류 없음', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '))
    void tableChecked

    // ── ③ 만든 .docx 를 앱의 Word 보기로 다시 열어 눈으로 확인 ─────
    await page.click('.hwp-file-bar__menu')
    await page.click('button[data-item="docx"]')
    await page.setInputFiles('#hwp-docx-input', join(APP, 'artifacts/docx-export/consult-opinion.docx'))
    await page.waitForSelector('.hwp-docx__page table', { timeout: 30000 })
    const viewer = await page.evaluate(() => {
      const pageNode = document.querySelector('.hwp-docx__page')
      return {
        tables: pageNode ? pageNode.querySelectorAll('table').length : 0,
        text: pageNode ? pageNode.textContent.replace(/\s+/g, ' ').trim().slice(0, 80) : '',
      }
    })
    check('만든 .docx 를 Word 보기로 다시 열면 표가 표로 그려짐', viewer.tables >= 1, `tables=${viewer.tables}`)
    await page.screenshot({ path: join(APP, 'artifacts/docx-export/docx-viewer.png'), fullPage: false })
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
