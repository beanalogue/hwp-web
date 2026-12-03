/**
 * Deterministic page fitting and layout tidying for Hangul (HWP / HWPX) documents.
 *
 * Uses live rhwp layout queries (`getPageInfo`, `getPageTextLayout`, `getPageControlLayout`,
 * `getLineInfo`, `getParaPropertiesAt`, `getCharPropertiesAt`, `getTableProperties`) to
 * diagnose and fix page breaks, reading units, table splitting/header repetition, bottom
 * border gaps, and short trailing lines in a single undoable transaction — without calling
 * any AI model and without altering text content, font family, font size, margins, or order.
 */

const PX_TO_MM = 25.4 / 96
const HWPUNIT_PER_PT = 100
const PARA_SPACING_UNIT_PER_PT = 200
/** getParaPropertiesAt reports spacingBefore/After at twice page pixels (96 dpi). */
const ptOfReportedSpacing = (raw) => Math.round((Number(raw) || 0) * 3.75) / 10
const pxToMm = (px) => Math.round((Number(px) || 0) * PX_TO_MM * 10) / 10

const MAX_SCAN_PARAS = 2500
const MAX_CHAIN_LENGTH = 6
const MAX_TRACKING_PASSES = 60
const MIN_BORDER_GAP_PT = 5.5
const EMPTY_BREAK_THRESHOLD_PERCENT = 65

/** @typedef {'minimal' | 'readable' | 'gongmun'} PageFitProfileName */

export const PAGEFIT_PROFILES = {
  minimal: {
    name: 'minimal',
    targetFillPercent: 80,
    keepHeadings: true,
    widowOrphan: true,
    fixBreakChains: true,
    fixHeaderOnlyCut: true,
    removeEmptyPageBreak: true,
    fixBottomBorderGap: true,
    units: false,
    repeatHeaders: false,
    holdWholeTables: false,
    splitBigTables: false,
    splitGapMm: 0,
    splitMinRatio: 0,
    minRows: 3,
    adjustShortLastLine: false,
    maxTightenPercent: -8,
    minLastLineFill: 0.3,
    maxShortWords: 2,
  },
  readable: {
    name: 'readable',
    targetFillPercent: 85,
    keepHeadings: true,
    widowOrphan: true,
    fixBreakChains: true,
    fixHeaderOnlyCut: true,
    removeEmptyPageBreak: true,
    fixBottomBorderGap: true,
    units: true,
    repeatHeaders: true,
    holdWholeTables: true,
    splitBigTables: true,
    splitGapMm: 40,
    splitMinRatio: 0.33,
    minRows: 3,
    adjustShortLastLine: true,
    maxTightenPercent: -8,
    minLastLineFill: 0.3,
    maxShortWords: 2,
  },
  gongmun: {
    name: 'gongmun',
    targetFillPercent: 85,
    keepHeadings: true,
    widowOrphan: true,
    fixBreakChains: true,
    fixHeaderOnlyCut: true,
    removeEmptyPageBreak: true,
    fixBottomBorderGap: true,
    units: true,
    repeatHeaders: true,
    holdWholeTables: true,
    splitBigTables: true,
    splitGapMm: 35,
    splitMinRatio: 0.2,
    minRows: 2,
    adjustShortLastLine: true,
    maxTightenPercent: -8,
    minLastLineFill: 0.3,
    maxShortWords: 2,
  },
}

/** Resolve a profile name (default 'readable') with optional flag overrides. */
export function resolvePageFitProfile(name = 'readable', overrides = {}) {
  const key = typeof name === 'string' && name in PAGEFIT_PROFILES ? name : null
  if (!key) {
    throw new Error(
      `unknown pagefit profile "${String(name)}": expected minimal, readable, or gongmun`,
    )
  }
  const base = PAGEFIT_PROFILES[key]
  return {
    ...base,
    ...(typeof overrides.adjustTracking === 'boolean'
      ? { adjustShortLastLine: overrides.adjustTracking }
      : {}),
  }
}

const HEADING_STYLE_RE = /^(개요|제목|장|절|Heading|Title)/i
const CAPTION_STYLE_RE = /^(캡션|표\s*제목|그림\s*제목|Caption)/i
const TABLE_CAPTION_RE =
  /^\s*(?:<[표그림]\s*\d+[^>]*>|\[[표그림]\s*\d+[^\]]*\]|[표그림]\s*\d+[.)\s:-])/
const TABLE_INTRO_RE =
  /(?:(?:아래|다음|위)\s*의?\s*(?:표|그림|도표|사진)|다음과\s*같|아래와\s*같|[:：]\s*$)/
const UNIT_LINE_RE = /^\s*[([]\s*단위\s*[:：]/
const NOTE_LINE_RE = /^\s*(?:※|주\s*[):：]|자료\s*[:：]|출처\s*[:：]|\*\s*\S)/
const ATTACH_START_RE = /^\s*붙임(?:\s|$)/
const CLOSING_MARK_RE = /(?:^|\s)끝\.\s*$/

const SYMBOL_MARK_RE = [/^\s*[□■▪]\s+\S/, /^\s*[○◦●]\s+\S/, /^\s*[-–—]\s+\S/, /^\s*[·•]\s+\S/]
const ORDERED_MARK_RE = [
  /^\s*[Ⅰ-Ⅹ]+\.\s+\S/,
  /^\s*\d{1,2}\.\s+\S/,
  /^\s*[가-하]\.\s+\S/,
  /^\s*\d{1,2}\)\s+\S/,
  /^\s*[가-하]\)\s+\S/,
  /^\s*\(\d{1,2}\)\s+\S/,
  /^\s*\([가-하]\)\s+\S/,
]

export function isTableCaptionLine(text, styleName = '') {
  return CAPTION_STYLE_RE.test(styleName) || TABLE_CAPTION_RE.test(text)
}

export function isTableIntroLine(text) {
  const trimmed = text.trim()
  return trimmed.length > 0 && trimmed.length <= 120 && TABLE_INTRO_RE.test(trimmed)
}

export function isUnitLine(text) {
  return UNIT_LINE_RE.test(text)
}

export function isNoteLine(text) {
  return NOTE_LINE_RE.test(text)
}

export function isAttachStart(text) {
  return ATTACH_START_RE.test(text)
}

export function isClosingMark(text) {
  return CLOSING_MARK_RE.test(text)
}

/**
 * Return item marker hierarchy (`{ family: 'sym' | 'ord', rank }`) or null.
 * Used to keep a parent item together with its first sub-item.
 */
export function itemMarkRank(text) {
  for (let i = 0; i < SYMBOL_MARK_RE.length; i++) {
    if (SYMBOL_MARK_RE[i].test(text)) return { family: 'sym', rank: i }
  }
  for (let i = 0; i < ORDERED_MARK_RE.length; i++) {
    if (ORDERED_MARK_RE[i].test(text)) return { family: 'ord', rank: i }
  }
  return null
}

/**
 * Decide whether a body paragraph acts as a section/part heading.
 */
export function isHeadingParagraph(para, bodyFontSizeHu) {
  const text = (para.text || '').trim()
  if (!text || para.hasTable) return false
  if (para.headType === 'Outline') return true
  if (HEADING_STYLE_RE.test(para.styleName || '')) return true
  if (
    text.length <= 60 &&
    para.bold === true &&
    bodyFontSizeHu > 0 &&
    para.fontSizeHu >= bodyFontSizeHu + 150
  ) {
    return true
  }
  return false
}

export function hasBottomBorder(paraProps) {
  return Number(paraProps?.borderBottom?.type ?? 0) > 0
}

export function hasBoxStyle(paraProps) {
  if (!paraProps) return false
  const anyBorder =
    Number(paraProps.borderTop?.type ?? 0) > 0 ||
    Number(paraProps.borderBottom?.type ?? 0) > 0 ||
    Number(paraProps.borderLeft?.type ?? 0) > 0 ||
    Number(paraProps.borderRight?.type ?? 0) > 0
  const hasFill = typeof paraProps.fillType === 'string' && paraProps.fillType !== 'none'
  return anyBorder || hasFill
}

/**
 * Pure reading-unit detector over a flat list of section paragraphs.
 * Each unit is `{ kind, startIdx, endIdx, hasNonTextObject }` (indices into `paras`).
 */
export function detectReadingUnits(paras, bodyFontSizeHu) {
  const units = []
  const n = paras.length

  const nextNonEmpty = (from) => {
    for (let i = from; i < n; i++) {
      if ((paras[i].text || '').trim() !== '' || paras[i].hasTable || paras[i].hasPicture) return i
    }
    return -1
  }

  for (let i = 0; i < n; i++) {
    const p = paras[i]
    const text = (p.text || '').trim()

    // 1. Heading + first content block
    if (isHeadingParagraph(p, bodyFontSizeHu)) {
      let end = i
      // consecutive headings belong to the same chain
      while (end + 1 < n && isHeadingParagraph(paras[end + 1], bodyFontSizeHu)) end++
      const content = nextNonEmpty(end + 1)
      if (content !== -1 && content - end <= 2) {
        const target = paras[content]
        if (target.hasTable || target.hasPicture || (target.lineCount ?? 1) <= 8) {
          units.push({
            kind: 'heading',
            startIdx: i,
            endIdx: content,
            hasNonTextObject: Boolean(target.hasTable || target.hasPicture),
          })
        }
      }
    }

    // 2. Table or picture with its caption, intro sentence, unit line, and trailing notes
    if (p.hasTable || p.hasPicture) {
      let start = i
      for (let back = i - 1; back >= Math.max(0, i - 3); back--) {
        const prev = paras[back]
        const prevText = (prev.text || '').trim()
        if (!prevText) continue
        if (
          isUnitLine(prevText) ||
          isTableCaptionLine(prevText, prev.styleName) ||
          isTableIntroLine(prevText)
        ) {
          start = back
        } else {
          break
        }
      }
      let end = i
      for (let fwd = i + 1; fwd < Math.min(n, i + 4); fwd++) {
        const nextText = (paras[fwd].text || '').trim()
        if (!nextText) break
        if (isNoteLine(nextText)) end = fwd
        else break
      }
      if (start < i || end > i) {
        units.push({
          kind: p.hasTable ? 'table' : 'figure',
          startIdx: start,
          endIdx: end,
          hasNonTextObject: true,
        })
      }
    }

    // 3. Attachment block ("붙임" ... "끝.")
    if (isAttachStart(text)) {
      let end = i
      for (let fwd = i + 1; fwd < Math.min(n, i + 12); fwd++) {
        const nextText = (paras[fwd].text || '').trim()
        if (!nextText) break
        end = fwd
        if (isClosingMark(nextText)) break
      }
      if (end > i) {
        units.push({ kind: 'attach', startIdx: i, endIdx: end, hasNonTextObject: false })
      }
    }

    // 4. Tail block (previous content line + closing "끝.")
    if (isClosingMark(text) && !isAttachStart(text) && i > 0) {
      const prev = i - 1
      if ((paras[prev].text || '').trim() !== '' && !paras[prev].hasTable) {
        units.push({ kind: 'tail', startIdx: prev, endIdx: i, hasNonTextObject: false })
      }
    }

    // 5. Boxed consecutive paragraphs
    if (p.boxed && (i === 0 || !paras[i - 1].boxed)) {
      let end = i
      while (end + 1 < n && paras[end + 1].boxed) end++
      if (end > i && end - i <= 10) {
        units.push({ kind: 'box', startIdx: i, endIdx: end, hasNonTextObject: false })
      }
    }

    // 6. Parent item + first deeper sub-item
    const mark = itemMarkRank(text)
    if (mark && !p.hasTable) {
      const next = nextNonEmpty(i + 1)
      if (next === i + 1) {
        const nextMark = itemMarkRank((paras[next].text || '').trim())
        if (nextMark && nextMark.family === mark.family && nextMark.rank > mark.rank) {
          units.push({
            kind: 'item',
            startIdx: i,
            endIdx: next,
            hasNonTextObject: Boolean(paras[next].hasTable || paras[next].hasPicture),
          })
        }
      }
    }
  }

  return units
}

function safeJson(raw, fallback = null) {
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function readParagraphText(doc, sec, para) {
  try {
    const len = doc.getParagraphLength(sec, para)
    if (len <= 0) return ''
    return doc.getTextRange(sec, para, 0, len)
  } catch {
    return ''
  }
}

function getStyleNameMap(doc) {
  const byId = new Map()
  try {
    const list = safeJson(doc.getStyleList(), [])
    if (Array.isArray(list)) {
      for (const s of list) {
        if (s && Number.isInteger(s.id)) byId.set(s.id, s.name || s.englishName || '')
      }
    }
  } catch {}
  return byId
}

/**
 * Scan the live layout and document structure for all single-column sections.
 */
function scanDocumentLayout(doc) {
  const pageCount = doc.pageCount()
  const sectionCount = doc.getSectionCount()
  const styleNames = getStyleNameMap(doc)

  /** @type {Set<number>} */
  const multiColumnSections = new Set()
  const pageSummaries = []

  // Map `sec/para` -> { firstPage, lastPage, lastLineWidthPx, columnWidthPx, runsOnLastLine }
  const paraLayout = new Map()
  // Map `sec/para/ctrl` -> { pages: Set<number>, rowPages: Map<number, Set<number>>, heightPx, yPx, pageFootPx, pageBodyHeightPx }
  const tableLayout = new Map()

  for (let page = 0; page < pageCount; page++) {
    const info = safeJson(doc.getPageInfo(page), {})
    const secIdx = Number.isInteger(info.sectionIndex) ? info.sectionIndex : 0
    const cols = Array.isArray(info.columns) && info.columns.length > 0 ? info.columns : null
    if (cols && cols.length > 1) {
      multiColumnSections.add(secIdx)
    }
    const top = info.headerArea
      ? info.headerArea.y + info.headerArea.height
      : (info.marginTop ?? 75.6) + (info.marginHeader ?? 0)
    const foot = info.footerArea?.y ?? (info.height ?? 1122.5) - (info.marginBottom ?? 56.7)
    const bodyHeight = Math.max(1, foot - top)
    const colWidth =
      cols?.[0]?.width ?? Math.max(1, (info.bodyRight ?? 680) - (info.bodyLeft ?? 113))

    const textLayout = safeJson(doc.getPageTextLayout(page), { runs: [] })
    const runs = Array.isArray(textLayout?.runs) ? textLayout.runs : []
    const controlLayout = safeJson(doc.getPageControlLayout(page), { controls: [] })
    const controls = Array.isArray(controlLayout?.controls) ? controlLayout.controls : []

    let maxBottom = top
    let firstBodyPara = null
    let lastBodyPara = null

    // Track per-paragraph lines on this page to compute last line fill ratio
    const pageParaLines = new Map()

    for (const run of runs) {
      if (run.cellPath) continue
      if (!Number.isInteger(run.secIdx) || !Number.isInteger(run.paraIdx)) continue
      const key = `${run.secIdx}/${run.paraIdx}`
      const bottom = (run.y ?? top) + (run.h ?? 0)
      if (/\S/.test(run.text ?? '')) {
        if (bottom > maxBottom) maxBottom = bottom
        if (!firstBodyPara) firstBodyPara = { sec: run.secIdx, para: run.paraIdx }
        lastBodyPara = { sec: run.secIdx, para: run.paraIdx }
      }

      let entry = paraLayout.get(key)
      if (!entry) {
        entry = {
          firstPage: page + 1,
          lastPage: page + 1,
          columnWidthPx: colWidth,
          lastLineWidthPx: 0,
          lastLineText: '',
        }
        paraLayout.set(key, entry)
      } else {
        entry.firstPage = Math.min(entry.firstPage, page + 1)
        entry.lastPage = Math.max(entry.lastPage, page + 1)
      }

      const lineY = Math.round((run.y ?? 0) * 2) / 2
      let lines = pageParaLines.get(key)
      if (!lines) {
        lines = new Map()
        pageParaLines.set(key, lines)
      }
      const lineBox = lines.get(lineY) ?? { minX: Infinity, maxX: -Infinity, text: '' }
      const rx = Number(run.x ?? 0)
      const rw = Number(run.w ?? 0)
      if ((run.text ?? '').length > 0) {
        lineBox.minX = Math.min(lineBox.minX, rx)
        lineBox.maxX = Math.max(lineBox.maxX, rx + rw)
        lineBox.text += run.text
      }
      lines.set(lineY, lineBox)
    }

    for (const [key, lines] of pageParaLines) {
      const ys = [...lines.keys()].sort((a, b) => a - b)
      const lastY = ys[ys.length - 1]
      const lastLine = lines.get(lastY)
      const entry = paraLayout.get(key)
      if (entry && lastLine && lastLine.maxX > lastLine.minX) {
        entry.lastLineWidthPx = lastLine.maxX - lastLine.minX
        entry.lastLineText = lastLine.text
      }
    }

    for (const ctrl of controls) {
      if (ctrl.headerFooter) continue
      if (!Number.isInteger(ctrl.secIdx) || !Number.isInteger(ctrl.paraIdx)) continue
      const bottom = (ctrl.y ?? top) + (ctrl.h ?? 0)
      if (bottom > maxBottom) maxBottom = bottom
      if (!firstBodyPara) firstBodyPara = { sec: ctrl.secIdx, para: ctrl.paraIdx }
      lastBodyPara = { sec: ctrl.secIdx, para: ctrl.paraIdx }

      if (ctrl.type === 'table' && Number.isInteger(ctrl.controlIdx)) {
        const tKey = `${ctrl.secIdx}/${ctrl.paraIdx}/${ctrl.controlIdx}`
        let tEntry = tableLayout.get(tKey)
        if (!tEntry) {
          tEntry = {
            sec: ctrl.secIdx,
            para: ctrl.paraIdx,
            controlIdx: ctrl.controlIdx,
            pages: new Set(),
            rowPages: new Map(),
            heightPx: 0,
            pageBodyHeightPx: bodyHeight,
          }
          tableLayout.set(tKey, tEntry)
        }
        tEntry.pages.add(page + 1)
        tEntry.heightPx += Number(ctrl.h ?? 0)
        for (const cell of Array.isArray(ctrl.cells) ? ctrl.cells : []) {
          if (!Number.isInteger(cell.row)) continue
          let rp = tEntry.rowPages.get(cell.row)
          if (!rp) {
            rp = new Set()
            tEntry.rowPages.set(cell.row, rp)
          }
          rp.add(page + 1)
        }
      }
    }

    const used = Math.max(0, Math.min(bodyHeight, maxBottom - top))
    const fillPercent = Math.round((used / bodyHeight) * 100)
    const freeMm = pxToMm(Math.max(0, bodyHeight - used))
    pageSummaries.push({
      page: page + 1,
      section: secIdx,
      fillPercent,
      freeMm,
      bodyHeightPx: bodyHeight,
      firstBodyPara,
      lastBodyPara,
    })
  }

  // Collect per-section paragraph records
  const sections = []
  const sizeCounts = new Map()
  let totalScanned = 0

  for (let sec = 0; sec < sectionCount; sec++) {
    if (multiColumnSections.has(sec)) {
      sections.push({ sec, skipped: true, reason: 'multi_column', paras: [] })
      continue
    }
    const count = doc.getParagraphCount(sec)
    const paras = []
    let truncated = false

    for (let para = 0; para < count; para++) {
      if (totalScanned >= MAX_SCAN_PARAS) {
        truncated = true
        break
      }
      totalScanned++
      const text = readParagraphText(doc, sec, para)
      const pProps = safeJson(doc.getParaPropertiesAt(sec, para), {})
      const cProps = text.length > 0 ? safeJson(doc.getCharPropertiesAt(sec, para, 0), {}) : {}
      const styleId = (() => {
        try {
          const info = safeJson(doc.getParagraphStyleId?.(sec, para), null)
          return typeof info === 'number' ? info : null
        } catch {
          return null
        }
      })()
      const styleName = styleId !== null ? (styleNames.get(styleId) ?? '') : ''

      let lineCount = 1
      try {
        const li = safeJson(doc.getLineInfo(sec, para, 0), null)
        if (li && Number.isInteger(li.lineCount) && li.lineCount >= 1) lineCount = li.lineCount
      } catch {}

      let controls = []
      try {
        const raw = safeJson(doc.getControls(sec, para), [])
        if (Array.isArray(raw)) controls = raw.filter((c) => c.para === para && c.list === 0)
      } catch {}
      const tableCtrls = controls.filter((c) => c.ctrlId === 'tbl' || c.ctrlId === 'tbl ')
      const pictureCtrls = controls.filter((c) => c.ctrlId === 'gso' || c.ctrlId === 'gso ')
      const hasInlineObjects = controls.some(
        (c) => c.ctrlId !== 'secd' && c.ctrlId !== 'cold' && c.ctrlId !== 'pgnp',
      )

      const fontSizeHu = Number(cProps?.fontSize ?? 1000)
      if (text.trim().length > 0 && tableCtrls.length === 0) {
        sizeCounts.set(fontSizeHu, (sizeCounts.get(fontSizeHu) ?? 0) + 1)
      }

      const layout = paraLayout.get(`${sec}/${para}`) ?? null
      const tables = tableCtrls.map((tc) => {
        const ci = tc.controlIndex
        const tProps = safeJson(doc.getTableProperties(sec, para, ci), {})
        const dims = safeJson(doc.getTableDimensions(sec, para, ci), {
          rowCount: 0,
          colCount: 0,
        })
        const rowCount = Number(dims.rowCount ?? dims.rows ?? 0)
        const colCount = Number(dims.colCount ?? dims.cols ?? 0)
        const tLayout = tableLayout.get(`${sec}/${para}/${ci}`) ?? null
        let firstRowStyled = false
        if (rowCount >= 2 && colCount >= 1) {
          try {
            const cell0 = safeJson(doc.getCellProperties(sec, para, ci, 0), {})
            const c0Char = safeJson(doc.getCellCharPropertiesAt(sec, para, ci, 0, 0, 0), {})
            firstRowStyled =
              cell0?.isHeader === true ||
              (typeof cell0?.fillType === 'string' && cell0.fillType !== 'none') ||
              c0Char?.bold === true
          } catch {}
        }
        return {
          controlIdx: ci,
          rows: rowCount,
          cols: colCount,
          props: tProps,
          firstRowStyled,
          layout: tLayout,
        }
      })

      paras.push({
        sec,
        para,
        text,
        styleName,
        props: pProps,
        charProps: cProps,
        fontSizeHu,
        bold: cProps?.bold === true,
        headType: pProps?.headType ?? 'None',
        lineCount,
        boxed: hasBoxStyle(pProps),
        hasTable: tables.length > 0,
        hasPicture: pictureCtrls.length > 0,
        hasInlineObjects,
        tables,
        layout,
      })
    }
    sections.push({ sec, skipped: false, truncated, paras })
  }

  // Most common body font size
  let bodyFontSizeHu = 1000
  let bestCount = -1
  for (const [sz, cnt] of sizeCounts) {
    if (cnt > bestCount || (cnt === bestCount && sz < bodyFontSizeHu)) {
      bestCount = cnt
      bodyFontSizeHu = sz
    }
  }

  return { pageCount, pageSummaries, sections, bodyFontSizeHu }
}

function isShortLastLineCandidate(p, profile) {
  if (!p.layout || p.lineCount < 2 || p.hasTable || p.hasPicture || p.hasInlineObjects) {
    return false
  }
  const align = (p.props?.alignment ?? 'justify').toLowerCase()
  if (align !== 'justify' && align !== 'left') return false
  const text = (p.text || '').trim()
  if (text.length < 15) return false
  const colW = p.layout.columnWidthPx || 0
  if (colW <= 0) return false
  const lastW = p.layout.lastLineWidthPx || 0
  if (lastW <= 0) return false
  const ratio = lastW / colW
  const lastWords = (p.layout.lastLineText || '').trim().split(/\s+/).filter(Boolean)
  if (ratio < profile.minLastLineFill) return true
  if (lastWords.length > 0 && lastWords.length <= profile.maxShortWords && ratio < 0.6) return true
  return false
}

/**
 * Read-only inspection of page fit and layout issues.
 */
export function inspectPageFit(doc, options = {}) {
  const profile = resolvePageFitProfile(options.profile ?? 'readable', options)
  const scan = scanDocumentLayout(doc)
  const issues = []
  const skippedSections = scan.sections.filter((s) => s.skipped).map((s) => s.sec + 1)

  // Page fill check (all pages except the last)
  for (let i = 0; i + 1 < scan.pageSummaries.length; i++) {
    const ps = scan.pageSummaries[i]
    if (scan.sections[ps.section]?.skipped) continue
    if (ps.fillPercent < profile.targetFillPercent) {
      issues.push({
        kind: 'empty_page',
        page: ps.page,
        sec: ps.section,
        para: ps.lastBodyPara?.para ?? 0,
        detail: `page ${ps.page} filled ${ps.fillPercent}% (${ps.freeMm}mm free)`,
      })
    }
  }

  for (const section of scan.sections) {
    if (section.skipped) continue
    const paras = section.paras
    const units = profile.units ? detectReadingUnits(paras, scan.bodyFontSizeHu) : []

    for (let i = 0; i < paras.length; i++) {
      const p = paras[i]
      const page = p.layout?.lastPage ?? null

      // Orphan heading at bottom of page
      if (isHeadingParagraph(p, scan.bodyFontSizeHu) && page !== null && i + 1 < paras.length) {
        const next = paras[i + 1]
        const nextPage = next.layout?.firstPage ?? null
        if (nextPage !== null && nextPage > page) {
          issues.push({
            kind: 'orphan_heading',
            page,
            sec: p.sec,
            para: p.para,
            detail: p.text.trim().slice(0, 40),
          })
        }
      }

      // Break chain conflict: keepWithNext followed by pageBreakBefore
      if (
        p.props?.keepWithNext === true &&
        i + 1 < paras.length &&
        paras[i + 1].props?.pageBreakBefore === true
      ) {
        issues.push({
          kind: 'break_chain_conflict',
          page: page ?? 1,
          sec: p.sec,
          para: p.para,
          detail: p.text.trim().slice(0, 40),
        })
      }

      // Bottom border gap check
      if (hasBottomBorder(p.props) && i + 1 < paras.length) {
        const afterPt = ptOfReportedSpacing(p.props?.spacingAfter)
        const nextBeforePt = ptOfReportedSpacing(paras[i + 1].props?.spacingBefore)
        if (afterPt > 0 || (!paras[i + 1].hasTable && nextBeforePt < MIN_BORDER_GAP_PT)) {
          issues.push({
            kind: 'bottom_border_gap',
            page: page ?? 1,
            sec: p.sec,
            para: p.para,
            detail: p.text.trim().slice(0, 40),
          })
        }
      }

      // Short trailing line check
      if (profile.adjustShortLastLine && isShortLastLineCandidate(p, profile)) {
        issues.push({
          kind: 'short_last_line',
          page: page ?? 1,
          sec: p.sec,
          para: p.para,
          detail: (p.layout?.lastLineText || '').trim().slice(0, 40),
        })
      }

      // Table checks
      for (const t of p.tables) {
        const pages = t.layout ? [...t.layout.pages].sort((a, b) => a - b) : []
        const overflowsPage = Boolean(t.layout && t.layout.heightPx > t.layout.pageBodyHeightPx)
        const spansPages = pages.length > 1 || overflowsPage

        if (spansPages && t.rows >= 3 && !t.props?.repeatHeader && t.firstRowStyled) {
          issues.push({
            kind: 'unrepeated_header',
            page: pages[0] ?? 1,
            sec: p.sec,
            para: p.para,
            detail:
              pages.length > 1
                ? `${t.rows}x${t.cols} table spans pages ${pages[0]}-${pages[pages.length - 1]}`
                : `${t.rows}x${t.cols} table exceeds page height on page ${pages[0] ?? 1}`,
          })
        }

        // Header-only split: page 0 of table has only row 0
        if (spansPages && t.layout && t.rows >= 2) {
          const firstPage = pages[0]
          const rowsOnFirst = [...t.layout.rowPages.entries()]
            .filter(([, pSet]) => pSet.has(firstPage))
            .map(([r]) => r)
          if (rowsOnFirst.length === 1 && rowsOnFirst[0] === 0) {
            issues.push({
              kind: 'header_only_table',
              page: firstPage,
              sec: p.sec,
              para: p.para,
              detail: `header row separated on page ${firstPage}`,
            })
          }
        }

        // Reading-order risk: whole block table without keepWithAnchor
        if (
          profile.holdWholeTables &&
          t.props?.treatAsChar === false &&
          t.props?.pageBreak === 0 &&
          t.props?.keepWithAnchor !== true &&
          t.layout &&
          t.layout.heightPx <= t.layout.pageBodyHeightPx
        ) {
          issues.push({
            kind: 'table_order_risk',
            page: pages[0] ?? 1,
            sec: p.sec,
            para: p.para,
            detail: 'whole block table lacks keepWithAnchor',
          })
        }
      }
    }

    // Reading-unit split check
    for (const unit of units) {
      const firstPage = paras[unit.startIdx]?.layout?.firstPage ?? null
      const lastPage = paras[unit.endIdx]?.layout?.lastPage ?? null
      if (firstPage !== null && lastPage !== null && lastPage > firstPage) {
        // Ignore a table unit whose table is intentionally split across pages with repeating header
        const tPara = paras.slice(unit.startIdx, unit.endIdx + 1).find((x) => x.hasTable)
        if (
          tPara &&
          tPara.tables.some((t) => t.props?.pageBreak === 1 && t.props?.repeatHeader === true) &&
          (paras[unit.startIdx]?.layout?.firstPage ?? firstPage) ===
            (tPara.tables[0]?.layout ? Math.min(...tPara.tables[0].layout.pages) : firstPage)
        ) {
          continue
        }
        issues.push({
          kind: 'broken_unit',
          page: firstPage,
          sec: paras[unit.startIdx].sec,
          para: paras[unit.startIdx].para,
          detail: `${unit.kind} split across pages ${firstPage}-${lastPage}`,
        })
      }
    }
  }

  return {
    profile: profile.name,
    pageCount: scan.pageCount,
    pages: scan.pageSummaries.map((p) => ({
      page: p.page,
      fillPercent: p.fillPercent,
      freeMm: p.freeMm,
    })),
    skippedSections,
    issues,
  }
}

/**
 * Find the start of a preceding `keepWithNext` chain (up to MAX_CHAIN_LENGTH paragraphs).
 */
function chainStartIndex(paras, idx) {
  let start = idx
  let steps = 0
  while (start > 0 && steps < MAX_CHAIN_LENGTH) {
    const prev = paras[start - 1]
    if (prev.props?.keepWithNext !== true) break
    if (prev.props?.pageBreakBefore === true) {
      start--
      break
    }
    start--
    steps++
  }
  return start
}

/**
 * Deterministically apply pagefit fixes to `doc`. Must be called inside a transaction.
 */
export function applyPageFit(doc, options = {}) {
  const profile = resolvePageFitProfile(options.profile ?? 'readable', options)
  const before = inspectPageFit(doc, options)
  if (options.dryRun) {
    return {
      profile: profile.name,
      dryRun: true,
      pagesBefore: before.pageCount,
      pagesAfter: before.pageCount,
      applied: [],
      remaining: before.issues,
      pages: before.pages,
    }
  }

  /** @type {Map<string, { kind: string, count: number }>} */
  const tally = new Map()
  const record = (kind, n = 1) => {
    if (n <= 0) return
    const cur = tally.get(kind) ?? { kind, count: 0 }
    cur.count += n
    tally.set(kind, cur)
  }

  const applyPara = (sec, para, patch) => {
    const res = safeJson(doc.applyParaFormat(sec, para, JSON.stringify(patch)), null)
    return res?.ok !== false
  }

  // Pass 1: baseline flags, bottom border gaps, break chains, table headers & holdWholeTables
  const scan1 = scanDocumentLayout(doc)
  const unitProtectedBreaks = new Set()

  doc.beginBatch()
  try {
    for (const section of scan1.sections) {
      if (section.skipped) continue
      const paras = section.paras
      const units = profile.units ? detectReadingUnits(paras, scan1.bodyFontSizeHu) : []

      // 1a. Keep headings + widow/orphan on multi-line body paragraphs
      for (let i = 0; i < paras.length; i++) {
        const p = paras[i]
        const patch = {}
        if (profile.keepHeadings && isHeadingParagraph(p, scan1.bodyFontSizeHu)) {
          if (p.props?.keepWithNext !== true) patch.keepWithNext = true
        } else if (profile.widowOrphan && p.lineCount >= 2 && !p.hasTable) {
          if (p.props?.widowOrphan !== true) patch.widowOrphan = true
        }
        if (Object.keys(patch).length > 0 && applyPara(p.sec, p.para, patch)) {
          if (patch.keepWithNext) record('keep_heading')
          if (patch.widowOrphan) record('widow_orphan')
          p.props = { ...p.props, ...patch }
        }
      }

      // 1b. Bottom border gap migration (avoid border-after overlap in Hangul)
      if (profile.fixBottomBorderGap) {
        for (let i = 0; i + 1 < paras.length; i++) {
          const p = paras[i]
          if (!hasBottomBorder(p.props)) continue
          const afterPt = ptOfReportedSpacing(p.props?.spacingAfter)
          const next = paras[i + 1]
          const nextBeforePt = ptOfReportedSpacing(next.props?.spacingBefore)
          const targetGapPt = Math.max(afterPt, nextBeforePt, MIN_BORDER_GAP_PT)
          if (afterPt > 0) {
            if (applyPara(p.sec, p.para, { spacingAfter: 0 })) {
              record('bottom_border_gap')
            }
          }
          if (!next.hasTable && nextBeforePt < targetGapPt) {
            applyPara(next.sec, next.para, {
              spacingBefore: Math.round(targetGapPt * PARA_SPACING_UNIT_PER_PT),
            })
          } else if (next.hasTable && next.tables[0]) {
            const t = next.tables[0]
            const wantHu = Math.round(targetGapPt * HWPUNIT_PER_PT)
            if (Number(t.props?.outerTop ?? 0) < wantHu) {
              try {
                doc.setTableProperties(
                  p.sec,
                  next.para,
                  t.controlIdx,
                  JSON.stringify({ outerTop: wantHu }),
                )
              } catch {}
            }
          }
        }
      }

      // 1c. Paragraph-only reading units: bind with keepWithNext + keepLines
      if (profile.units) {
        for (const unit of units) {
          if (unit.hasNonTextObject) continue
          for (let j = unit.startIdx; j < unit.endIdx; j++) {
            const p = paras[j]
            const patch = {}
            if (p.props?.keepWithNext !== true) patch.keepWithNext = true
            if (p.lineCount <= 4 && p.props?.keepLines !== true) patch.keepLines = true
            if (Object.keys(patch).length > 0 && applyPara(p.sec, p.para, patch)) {
              record('unit_keep')
              p.props = { ...p.props, ...patch }
            }
          }
        }
      }

      // 1d. Break-chain correction: move pageBreakBefore to the start of a keepWithNext chain
      if (profile.fixBreakChains) {
        for (let i = 1; i < paras.length; i++) {
          if (paras[i].props?.pageBreakBefore !== true) continue
          const start = chainStartIndex(paras, i)
          if (start < i) {
            if (
              applyPara(paras[i].sec, paras[i].para, { pageBreakBefore: false }) &&
              applyPara(paras[start].sec, paras[start].para, { pageBreakBefore: true })
            ) {
              paras[i].props = { ...paras[i].props, pageBreakBefore: false }
              paras[start].props = { ...paras[start].props, pageBreakBefore: true }
              record('move_break_to_chain_start')
            }
          }
        }
      }

      // 1e. Table properties: repeat header on multi-page tables, keepWithAnchor on whole block tables
      for (let i = 0; i < paras.length; i++) {
        const p = paras[i]
        for (const t of p.tables) {
          const pages = t.layout ? [...t.layout.pages].sort((a, b) => a - b) : []
          const overflowsPage = Boolean(t.layout && t.layout.heightPx > t.layout.pageBodyHeightPx)
          const spansPages = pages.length > 1 || overflowsPage
          const tPatch = {}

          if (profile.repeatHeaders && spansPages && t.rows >= 3 && t.firstRowStyled) {
            if (t.props?.repeatHeader !== true) {
              tPatch.repeatHeader = true
              if (overflowsPage && t.props?.treatAsChar === true) {
                // Inline (treatAsChar) tables cannot split or repeat headers in Hangul
                tPatch.treatAsChar = false
                if (t.props?.pageBreak !== 1) tPatch.pageBreak = 1
              }
              for (let c = 0; c < t.cols; c++) {
                try {
                  doc.setCellProperties(
                    p.sec,
                    p.para,
                    t.controlIdx,
                    c,
                    JSON.stringify({ isHeader: true }),
                  )
                } catch {}
              }
            }
          }

          if (
            profile.holdWholeTables &&
            t.props?.treatAsChar === false &&
            t.props?.pageBreak === 0 &&
            t.props?.keepWithAnchor !== true &&
            t.layout &&
            t.layout.heightPx <= t.layout.pageBodyHeightPx
          ) {
            tPatch.keepWithAnchor = true
          }

          if (Object.keys(tPatch).length > 0) {
            try {
              doc.setTableProperties(p.sec, p.para, t.controlIdx, JSON.stringify(tPatch))
              if (tPatch.repeatHeader) record('repeat_table_header')
              if (tPatch.keepWithAnchor) record('hold_whole_table')
            } catch {}
          }
        }
      }
    }
  } finally {
    doc.endBatch()
  }

  // Pass 2: layout-dependent adjustments (re-measured after Pass 1)
  const scan2 = scanDocumentLayout(doc)
  doc.beginBatch()
  try {
    for (const section of scan2.sections) {
      if (section.skipped) continue
      const paras = section.paras
      const units = profile.units ? detectReadingUnits(paras, scan2.bodyFontSizeHu) : []

      // 2a. Remove unnecessary forced page breaks after a mostly empty page
      if (profile.removeEmptyPageBreak) {
        for (let idx = 1; idx < scan2.pageSummaries.length; idx++) {
          const prevPage = scan2.pageSummaries[idx - 1]
          const curPage = scan2.pageSummaries[idx]
          if (prevPage.section !== section.sec || curPage.section !== section.sec) continue
          if (prevPage.fillPercent >= EMPTY_BREAK_THRESHOLD_PERCENT) continue
          const first = curPage.firstBodyPara
          if (!first || first.para === 0) continue
          const p = paras[first.para]
          if (
            p &&
            p.props?.pageBreakBefore === true &&
            !unitProtectedBreaks.has(`${p.sec}/${p.para}`)
          ) {
            if (applyPara(p.sec, p.para, { pageBreakBefore: false })) {
              p.props = { ...p.props, pageBreakBefore: false }
              record('remove_empty_break')
            }
          }
        }
      }

      // 2b. Split big whole tables that leave a large empty gap on the preceding page
      if (profile.splitBigTables && profile.splitGapMm > 0) {
        for (let i = 0; i < paras.length; i++) {
          const p = paras[i]
          for (const t of p.tables) {
            if (t.props?.pageBreak !== 0 || t.rows < profile.minRows * 2 || !t.layout) continue
            const startPage = Math.min(...t.layout.pages)
            if (startPage <= 1) continue
            const prevSummary = scan2.pageSummaries[startPage - 2]
            if (!prevSummary || prevSummary.freeMm < profile.splitGapMm) continue
            const ratio = t.layout.heightPx / Math.max(1, t.layout.pageBodyHeightPx)
            if (ratio < profile.splitMinRatio) continue
            const patch = {
              pageBreak: 1,
              keepWithAnchor: false,
              ...(t.firstRowStyled ? { repeatHeader: true } : {}),
            }
            try {
              doc.setTableProperties(p.sec, p.para, t.controlIdx, JSON.stringify(patch))
              if (t.firstRowStyled) {
                for (let c = 0; c < t.cols; c++) {
                  try {
                    doc.setCellProperties(
                      p.sec,
                      p.para,
                      t.controlIdx,
                      c,
                      JSON.stringify({ isHeader: true }),
                    )
                  } catch {}
                }
              }
              record('split_big_table')
            } catch {}
          }
        }
      }

      // 2c. Header-only table cut -> move table (and its keep chain) to next page
      if (profile.fixHeaderOnlyCut) {
        for (let i = 0; i < paras.length; i++) {
          const p = paras[i]
          for (const t of p.tables) {
            if (!t.layout || t.layout.pages.size <= 1 || t.rows < 2) continue
            const firstPage = Math.min(...t.layout.pages)
            const rowsOnFirst = [...t.layout.rowPages.entries()]
              .filter(([, pSet]) => pSet.has(firstPage))
              .map(([r]) => r)
            if (rowsOnFirst.length === 1 && rowsOnFirst[0] === 0) {
              const targetIdx = chainStartIndex(paras, i)
              const target = paras[targetIdx]
              if (target.para > 0 && target.props?.pageBreakBefore !== true) {
                if (applyPara(target.sec, target.para, { pageBreakBefore: true })) {
                  unitProtectedBreaks.add(`${target.sec}/${target.para}`)
                  record('fix_header_only_cut')
                }
              }
            }
          }
        }
      }

      // 2d. Units containing non-text objects (caption/intro + table/picture) split across pages
      if (profile.units) {
        for (const unit of units) {
          if (!unit.hasNonTextObject) continue
          const firstPage = paras[unit.startIdx]?.layout?.firstPage ?? null
          const lastPage = paras[unit.endIdx]?.layout?.lastPage ?? null
          if (firstPage === null || lastPage === null || lastPage <= firstPage) continue
          // Only break before the unit if the table inside is not intentionally split across pages
          const tPara = paras.slice(unit.startIdx, unit.endIdx + 1).find((x) => x.hasTable)
          if (tPara?.tables.some((t) => t.props?.pageBreak === 1)) continue
          const startIdx = chainStartIndex(paras, unit.startIdx)
          const target = paras[startIdx]
          if (target.para > 0 && target.props?.pageBreakBefore !== true) {
            if (applyPara(target.sec, target.para, { pageBreakBefore: true })) {
              unitProtectedBreaks.add(`${target.sec}/${target.para}`)
              record('keep_object_unit')
            }
          }
        }
      }
    }
  } finally {
    doc.endBatch()
  }

  // Pass 3: short trailing line tracking micro-adjustment (requires per-step line measurement)
  if (profile.adjustShortLastLine) {
    const scan3 = scanDocumentLayout(doc)
    let tightened = 0
    for (const section of scan3.sections) {
      if (section.skipped) continue
      for (const p of section.paras) {
        if (tightened >= MAX_TRACKING_PASSES) break
        if (!isShortLastLineCandidate(p, profile)) continue
        const len = doc.getParagraphLength(p.sec, p.para)
        if (len <= 0) continue

        // Skip paragraphs with mixed character shapes so we never overwrite intentional styling
        const runs = safeJson(doc.getCharShapeRuns(p.sec, p.para, 0, len), [])
        if (!Array.isArray(runs) || runs.length !== 1) continue

        const origSpacings = Array.isArray(p.charProps?.spacings)
          ? p.charProps.spacings.slice(0, 7)
          : [0, 0, 0, 0, 0, 0, 0]
        const baseSpacing = Number(origSpacings[0] ?? 0)
        const minSpacing = Math.max(-15, baseSpacing + profile.maxTightenPercent)
        const origLines = p.lineCount
        let succeeded = false

        for (let next = baseSpacing - 1; next >= minSpacing; next--) {
          const arr = [next, next, next, next, next, next, next]
          doc.applyCharFormat(p.sec, p.para, 0, len, JSON.stringify({ spacings: arr }))
          const li = safeJson(doc.getLineInfo(p.sec, p.para, 0), null)
          if (li && Number.isInteger(li.lineCount) && li.lineCount < origLines) {
            succeeded = true
            tightened++
            record('tighten_short_last_line')
            break
          }
        }
        if (!succeeded) {
          doc.applyCharFormat(p.sec, p.para, 0, len, JSON.stringify({ spacings: origSpacings }))
        }
      }
    }
  }

  const after = inspectPageFit(doc, options)
  return {
    profile: profile.name,
    dryRun: false,
    pagesBefore: before.pageCount,
    pagesAfter: after.pageCount,
    applied: [...tally.values()],
    remaining: after.issues,
    pages: after.pages,
  }
}
