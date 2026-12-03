/**
 * HWPX → Word(.docx) 내보내기 — 브라우저 안에서만 만든다.
 *
 * 편집기가 들고 있는 문서를 `host().exportBytes('hwpx')` 로 HWPX(OWPML) 바이트로 받아,
 * 그 XML을 읽어 문단·글자 서식·표를 Word 문서로 옮긴다. 변환은 두 라이브러리로 한다.
 *  - JSZip: HWPX(zip) 풀기
 *  - docx: Word 문서(zip) 만들기
 * 둘 다 필요할 때만 `./vendor/` 에서 불러온다(첫 화면을 무겁게 하지 않는다).
 *
 * 옮기는 것: 문단(스타일 이름으로 제목/개요 수준), 굵게·기울임·밑줄·취소선·글자색·크기·글꼴,
 * 문단 정렬·줄 간격, 표(행·열·셀 병합·셀 세로 정렬). 옮기지 않는 것: 그림·도형·각주·머리말/
 * 꼬리말·필드·메모 — Word 문서에서 글과 표만 남는다.
 */

const scriptLoads = new Map()

function loadClassicScript(path) {
  const url = new URL(path, import.meta.url).href
  if (scriptLoads.has(url)) return scriptLoads.get(url)
  const promise = new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = url
    script.async = true
    script.onload = () => resolve(true)
    script.onerror = () => reject(new Error(`${path} 를 불러오지 못했습니다.`))
    document.head.append(script)
  })
  scriptLoads.set(url, promise)
  promise.catch(() => scriptLoads.delete(url))
  return promise
}

async function docxLib() {
  if (!window.docx) await loadClassicScript('./vendor/docx.iife.js')
  if (!window.docx || !window.docx.Document) throw new Error('Word 문서 생성기를 불러오지 못했습니다.')
  return window.docx
}

async function zipLib() {
  if (!window.JSZip) await loadClassicScript('./vendor/jszip.min.js')
  if (!window.JSZip) throw new Error('압축 해제 도구를 불러오지 못했습니다.')
  return window.JSZip
}

// ─────────────────────────────────────────────────────────────
// HWPX(OWPML) 읽기
// ─────────────────────────────────────────────────────────────

function childrenNamed(node, name) {
  const out = []
  if (!node) return out
  for (const child of node.children) {
    if (child.localName === name) out.push(child)
  }
  return out
}

function attr(node, name) {
  return node && node.getAttribute ? node.getAttribute(name) : null
}

/** 문단 안의 글자 조각 — `<hp:run>` 별로 글자와 글자 모양 참조를 모은다. */
function runsOfParagraph(paragraph) {
  const runs = []
  const tables = []
  for (const run of childrenNamed(paragraph, 'run')) {
    const charPr = attr(run, 'charPrIDRef') || '0'
    let text = ''
    for (const node of run.children) {
      const name = node.localName
      if (name === 't') text += node.textContent || ''
      else if (name === 'tab') text += '\t'
      else if (name === 'lineBreak') text += '\n'
      else if (name === 'tbl') tables.push(node)
    }
    if (text) runs.push({ text, charPr })
  }
  return { runs, tables }
}

function textOfParagraph(paragraph) {
  return runsOfParagraph(paragraph).runs.map((run) => run.text).join('')
}

/**
 * HWPX 안의 글자 모양·문단 모양·스타일 표를 만든다.
 * 글자 크기(height)는 1/100 pt, Word 는 1/2 pt 라 100 으로 나눠 2배 한다.
 */
function readHeader(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml')
  const charPrs = new Map()
  const paraPrs = new Map()
  const styles = new Map()
  const fonts = new Map()

  for (const face of doc.getElementsByTagNameNS('*', 'fontface')) {
    const lang = String(attr(face, 'lang') || '').toUpperCase()
    if (lang !== 'HANGUL') continue
    for (const font of childrenNamed(face, 'font')) {
      fonts.set(attr(font, 'id'), attr(font, 'face') || '')
    }
  }

  for (const cp of doc.getElementsByTagNameNS('*', 'charPr')) {
    const id = attr(cp, 'id')
    if (id === null) continue
    const ref = cp.getElementsByTagNameNS('*', 'fontRef')[0]
    charPrs.set(id, {
      height: Number(attr(cp, 'height') || 1000),
      color: String(attr(cp, 'textColor') || '').replace('#', ''),
      bold: Boolean(cp.getElementsByTagNameNS('*', 'bold').length),
      italic: Boolean(cp.getElementsByTagNameNS('*', 'italic').length),
      strike: Boolean(cp.getElementsByTagNameNS('*', 'strikeout').length)
        && String(attr(cp.getElementsByTagNameNS('*', 'strikeout')[0], 'shape') || 'NONE') !== 'NONE',
      underline: (() => {
        const node = cp.getElementsByTagNameNS('*', 'underline')[0]
        return Boolean(node) && String(attr(node, 'type') || 'NONE') !== 'NONE'
      })(),
      font: (() => {
        const id2 = ref ? attr(ref, 'hangul') : null
        return id2 !== null && fonts.has(id2) ? fonts.get(id2) : ''
      })(),
    })
  }

  for (const pp of doc.getElementsByTagNameNS('*', 'paraPr')) {
    const id = attr(pp, 'id')
    if (id === null) continue
    const align = pp.getElementsByTagNameNS('*', 'align')[0]
    const line = pp.getElementsByTagNameNS('*', 'lineSpacing')[0]
    paraPrs.set(id, {
      align: align ? String(attr(align, 'horizontal') || '') : '',
      linePercent: line && String(attr(line, 'type') || '') === 'PERCENT'
        ? Number(attr(line, 'value') || 0)
        : 0,
    })
  }

  for (const st of doc.getElementsByTagNameNS('*', 'style')) {
    const id = attr(st, 'id')
    if (id === null) continue
    styles.set(id, {
      name: attr(st, 'name') || '',
      engName: attr(st, 'engName') || '',
    })
  }

  return { charPrs, paraPrs, styles }
}

/** 표의 셀을 (행, 열) 격자에 놓는다 — 병합 셀은 자리를 비워 둔다. */
function tableGrid(tbl) {
  const rows = childrenNamed(tbl, 'tr')
  const grid = []
  rows.forEach((tr, rowIndex) => {
    if (!grid[rowIndex]) grid[rowIndex] = []
    for (const tc of childrenNamed(tr, 'tc')) {
      const addr = childrenNamed(tc, 'cellAddr')[0]
      const span = childrenNamed(tc, 'cellSpan')[0]
      const col = Number(attr(addr, 'colAddr') || 0)
      const row = Number(attr(addr, 'rowAddr') || rowIndex)
      const colSpan = Math.max(1, Number(attr(span, 'colSpan') || 1))
      const rowSpan = Math.max(1, Number(attr(span, 'rowSpan') || 1))
      if (!grid[row]) grid[row] = []
      grid[row].push({ tc, col, row, colSpan, rowSpan })
    }
  })
  return { grid, rowCount: Math.max(rows.length, grid.length) }
}

function cellSize(tc) {
  const size = childrenNamed(tc, 'cellSz')[0]
  return Number(attr(size, 'width') || 0)
}

function cellVerticalAlign(tc) {
  const sub = childrenNamed(tc, 'subList')[0]
  const value = String(attr(sub, 'vertAlign') || 'CENTER').toUpperCase()
  if (value === 'TOP') return 'top'
  if (value === 'BOTTOM') return 'bottom'
  return 'center'
}

function cellParagraphs(tc) {
  const sub = childrenNamed(tc, 'subList')[0]
  if (!sub) return []
  return childrenNamed(sub, 'p')
}

// ─────────────────────────────────────────────────────────────
// docx 만들기
// ─────────────────────────────────────────────────────────────

/** HWPUNIT(1/7200 inch) → twips(1/1440 inch) */
function huToTwip(value) {
  return Math.max(0, Math.round(Number(value || 0) / 5))
}

function headingFor(style) {
  if (!style) return null
  const eng = String(style.engName || '')
  const name = String(style.name || '')
  const outline = /^Outline\s*([1-9])$/i.exec(eng) || /^개요\s*([1-9])$/.exec(name)
  if (outline) return Number(outline[1])
  if (/^Title$/i.test(eng) || /^제목$/.test(name)) return 'title'
  return null
}

function buildConverter(lib, header) {
  const {
    Paragraph, TextRun, Table, TableRow, TableCell,
    WidthType, AlignmentType, HeadingLevel, VerticalAlign, BorderStyle, TableLayoutType,
  } = lib

  const ALIGN = {
    LEFT: AlignmentType.LEFT,
    RIGHT: AlignmentType.RIGHT,
    CENTER: AlignmentType.CENTER,
    JUSTIFY: AlignmentType.JUSTIFIED,
    DISTRIBUTE: AlignmentType.JUSTIFIED,
  }
  const BORDER = { style: BorderStyle.SINGLE, size: 4, color: '000000' }
  const BORDERS = { top: BORDER, bottom: BORDER, left: BORDER, right: BORDER }

  function fontFor(charPrId) {
    const cp = header.charPrs.get(String(charPrId || '0'))
    if (!cp || !cp.font) return null
    const face = cp.font
    // 한글 Windows 에서 흔한 대체 글꼴 — 없으면 Word 가 다시 고른다.
    const latin = /바탕/.test(face) ? 'Batang' : /돋움/.test(face) ? 'Malgun Gothic' : face
    return { ascii: latin, eastAsia: face, hAnsi: latin }
  }

  function runFrom(text, charPrId) {
    const cp = header.charPrs.get(String(charPrId || '0')) || {}
    const parts = String(text).split('\n')
    const children = []
    parts.forEach((part, index) => {
      if (index > 0) children.push(new TextRun({ break: 1 }))
      if (!part) return
      children.push(new TextRun({
        text: part,
        bold: cp.bold || undefined,
        italics: cp.italic || undefined,
        underline: cp.underline ? {} : undefined,
        strike: cp.strike || undefined,
        color: cp.color && cp.color !== '000000' ? cp.color : undefined,
        size: cp.height ? Math.max(2, Math.round(cp.height / 50)) : undefined,
        font: fontFor(charPrId) || undefined,
      }))
    })
    return children
  }

  function paragraphFrom(node) {
    const styleId = attr(node, 'styleIDRef')
    const style = header.styles.get(String(styleId || '0'))
    const heading = headingFor(style)
    const paraPr = header.paraPrs.get(String(attr(node, 'paraPrIDRef') || '0')) || {}
    const { runs } = runsOfParagraph(node)
    const children = []
    for (const run of runs) children.push(...runFrom(run.text, run.charPr))
    const options = { children }
    if (heading === 'title') options.heading = HeadingLevel.TITLE
    else if (heading) options.heading = [null, HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6][Math.min(6, heading)]
    if (paraPr.align && ALIGN[paraPr.align]) options.alignment = ALIGN[paraPr.align]
    if (paraPr.linePercent) options.spacing = { line: Math.round((paraPr.linePercent * 240) / 100) }
    return new Paragraph(options)
  }

  function tableFrom(tbl) {
    const { grid, rowCount } = tableGrid(tbl)
    const colCount = Number(attr(tbl, 'colCnt') || 0)
      || Math.max(...grid.map((row) => Math.max(0, ...row.map((cell) => cell.col + cell.colSpan))), 1)
    const tableWidth = huToTwip(Number(attr(childrenNamed(tbl, 'sz')[0], 'width') || 0)) || 9000
    const columnWidths = []
    // 열 너비는 첫 행(병합되지 않은 셀)에서 얻는다. 없으면 같은 너비로 나눈다.
    for (let c = 0; c < colCount; c += 1) {
      const first = (grid[0] || []).find((cell) => cell.col === c && cell.colSpan === 1)
      columnWidths[c] = first ? huToTwip(cellSize(first.tc)) : Math.round(tableWidth / colCount)
    }
    const rows = []
    const occupied = new Set()
    for (let r = 0; r < rowCount; r += 1) {
      const cells = (grid[r] || []).slice().sort((a, b) => a.col - b.col)
      const children = []
      let column = 0
      for (const cell of cells) {
        while (occupied.has(`${r}:${column}`)) column += 1
        const width = columnWidths.slice(column, column + cell.colSpan).reduce((a, b) => a + b, 0) || undefined
        const paragraphs = cellParagraphs(cell.tc).map((p) => paragraphFrom(p))
        const content = []
        for (const p of paragraphs) content.push(p)
        children.push(new TableCell({
          children: content.length ? content : [new Paragraph({})],
          columnSpan: cell.colSpan > 1 ? cell.colSpan : undefined,
          rowSpan: cell.rowSpan > 1 ? cell.rowSpan : undefined,
          verticalAlign: cellVerticalAlign(cell.tc) === 'top' ? VerticalAlign.TOP
            : cellVerticalAlign(cell.tc) === 'bottom' ? VerticalAlign.BOTTOM : VerticalAlign.CENTER,
          width: width ? { size: width, type: WidthType.DXA } : undefined,
          borders: BORDERS,
        }))
        for (let dc = 0; dc < cell.colSpan; dc += 1) {
          for (let dr = 0; dr < cell.rowSpan; dr += 1) occupied.add(`${r + dr}:${column + dc}`)
        }
        column += cell.colSpan
      }
      if (children.length) rows.push(new TableRow({ children }))
    }
    return new Table({
      rows,
      width: { size: tableWidth, type: WidthType.DXA },
      columnWidths,
      layout: TableLayoutType.FIXED,
      borders: BORDERS,
    })
  }

  /** 문단 하나 → 문서 블록(문단 + 그 안의 표). 표는 문단 사이의 블록으로 올린다. */
  function blocksFrom(node) {
    const blocks = []
    const { runs, tables } = runsOfParagraph(node)
    const text = runs.map((run) => run.text).join('')
    if (text || tables.length === 0) blocks.push(paragraphFrom(node))
    for (const tbl of tables) blocks.push(tableFrom(tbl))
    return blocks
  }

  function blocksFromSection(section) {
    const blocks = []
    for (const node of section.children) {
      if (node.localName === 'p') blocks.push(...blocksFrom(node))
    }
    return blocks
  }

  return { blocksFromSection }
}

// ─────────────────────────────────────────────────────────────
// 바깥에 내놓는 것
// ─────────────────────────────────────────────────────────────

/** HWPX 바이트 → .docx 바이트 (Uint8Array). */
export async function hwpxToDocxBytes(hwpxBytes, { title = '문서', author = 'S&R Lab' } = {}) {
  const [lib, JSZip] = await Promise.all([docxLib(), zipLib()])
  const zip = await JSZip.loadAsync(hwpxBytes)
  const headerFile = zip.file('Contents/header.xml')
  const headerXml = headerFile ? await headerFile.async('string') : '<hh:header xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"/>'
  const header = readHeader(headerXml)

  const sectionNames = Object.keys(zip.files)
    .filter((name) => /^Contents\/section\d+\.xml$/.test(name))
    .sort((a, b) => Number(/(\d+)/.exec(a)[1]) - Number(/(\d+)/.exec(b)[1]))
  if (sectionNames.length === 0) throw new Error('HWPX 안에서 본문(section)을 찾지 못했습니다.')

  let blocks = []
  for (const name of sectionNames) {
    const xml = await zip.file(name).async('string')
    const doc = new DOMParser().parseFromString(xml, 'application/xml')
    const root = doc.documentElement
    const converter = buildConverter(lib, header)
    const sectionBlocks = converter.blocksFromSection(root)
    if (blocks.length && sectionBlocks.length) {
      blocks.push(new lib.Paragraph({ children: [new lib.TextRun({ break: 1 })] }))
    }
    blocks = blocks.concat(sectionBlocks)
  }
  if (blocks.length === 0) blocks.push(new lib.Paragraph({}))

  const doc = new lib.Document({
    creator: author,
    title,
    description: 'S&R Lab 문서실에서 내보낸 Word 문서',
    styles: {
      default: {
        document: {
          run: { font: { ascii: 'Batang', eastAsia: '함초롬바탕', hAnsi: 'Batang' }, size: 20 },
          paragraph: { spacing: { line: 240, after: 0 } },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: 1134, right: 1134, bottom: 1134, left: 1134 },
          },
        },
        children: blocks,
      },
    ],
  })
  const blob = await lib.Packer.toBlob(doc)
  return new Uint8Array(await blob.arrayBuffer())
}

/** 지금 열린 문서(편집기)의 HWPX 바이트를 .docx 로 바꾼다. */
export async function exportCurrentDocx(host, { title } = {}) {
  if (!host || !host.exportBytes) throw new Error('편집기가 준비되지 않았습니다.')
  const hwpx = host.exportBytes('hwpx')
  if (!hwpx || hwpx.length === 0) throw new Error('문서를 내보내지 못했습니다.')
  return hwpxToDocxBytes(hwpx, { title })
}

export function downloadBytes(bytes, fileName, mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
  const blob = new Blob([bytes], { type: mime })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 15000)
}
