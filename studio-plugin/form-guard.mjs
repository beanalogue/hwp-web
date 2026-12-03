/**
 * Form-fill guard for Hangul (HWP / HWPX) documents.
 *
 * Verifies that filling a form did not break table grid structure, unexpectedly push tables
 * or cells onto extra pages, or leave unfilled placeholder markers (`○○`, `(예시)`, user
 * forbidden words) behind in body text, table cells, click-here fields, or document metadata.
 */

const DEFAULT_PLACEHOLDER_PATTERNS = [
  { label: '○○', re: /[○◯〇]{2,}/ },
  { label: '□□', re: /□{2,}/ },
  { label: 'OOO', re: /\bO{3,}\b/ },
  { label: '(예시)', re: /\(\s*예시[^)]*\)/ },
  { label: 'YYYY', re: /\bYYYY\b/ },
  { label: '홍길동', re: /홍길동/ },
]

function safeJson(raw, fallback = null) {
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function readBodyText(doc, sec, para) {
  try {
    const len = doc.getParagraphLength(sec, para)
    return len > 0 ? doc.getTextRange(sec, para, 0, len) : ''
  } catch {
    return ''
  }
}

function readCellText(doc, sec, para, cellPath) {
  try {
    const pathJson = JSON.stringify(cellPath)
    const len = doc.getCellParagraphLengthByPath(sec, para, pathJson)
    return len > 0 ? doc.getTextInCellByPath(sec, para, pathJson, 0, len) : ''
  } catch {
    return ''
  }
}

/**
 * Capture a compact structural fingerprint of every table and page count before form filling.
 */
export function snapshotFormStructure(doc, tablesOf, gridOf) {
  const { tables } = tablesOf(doc)
  const tableFingerprints = tables.map((table, idx) => {
    let spanSig = ''
    try {
      spanSig = gridOf(doc, table)
        .map((c) => `${c.row},${c.col},${c.rowSpan}x${c.colSpan}`)
        .join(';')
    } catch {}
    return {
      table: idx + 1,
      rows: table.rows,
      cols: table.cols,
      spanSig,
    }
  })
  return {
    pageCount: doc.pageCount(),
    tableCount: tables.length,
    tables: tableFingerprints,
  }
}

function findResiduesInText(text, forbidWords, checkPlaceholders) {
  const hits = []
  if (checkPlaceholders) {
    for (const pat of DEFAULT_PLACEHOLDER_PATTERNS) {
      const m = text.match(pat.re)
      if (m) hits.push({ kind: 'placeholder', token: pat.label, match: m[0] })
    }
  }
  for (const word of forbidWords) {
    if (!word) continue
    if (text.includes(word)) {
      hits.push({ kind: 'forbidden', token: word, match: word })
    }
  }
  return hits
}

/**
 * Check a document after form filling for:
 *  1) table structure changes against an optional baseline snapshot
 *  2) page-count growth against the baseline
 *  3) leftover placeholder tokens (`○○`, `(예시)`, etc.) or forbidden strings across
 *     body paragraphs, table cells, click-here fields, and summary metadata.
 */
export function checkFormGuard(doc, helpers, options = {}) {
  const { tablesOf, gridOf, cellAt } = helpers
  const baseline = options.baseline ?? null
  const checkPlaceholders = options.checkPlaceholders !== false
  const forbidWords = Array.isArray(options.forbidWords)
    ? options.forbidWords.filter((w) => typeof w === 'string' && w.trim() !== '')
    : []

  const current = snapshotFormStructure(doc, tablesOf, gridOf)
  const structureDiffs = []

  if (baseline) {
    if (baseline.tableCount !== current.tableCount) {
      structureDiffs.push({
        kind: 'table_count_changed',
        before: baseline.tableCount,
        after: current.tableCount,
      })
    }
    const common = Math.min(baseline.tables.length, current.tables.length)
    for (let i = 0; i < common; i++) {
      const b = baseline.tables[i]
      const c = current.tables[i]
      if (b.rows !== c.rows || b.cols !== c.cols) {
        structureDiffs.push({
          kind: 'table_dimensions_changed',
          table: i + 1,
          before: `${b.rows}x${b.cols}`,
          after: `${c.rows}x${c.cols}`,
        })
      } else if (b.spanSig !== c.spanSig) {
        structureDiffs.push({
          kind: 'table_merges_changed',
          table: i + 1,
        })
      }
    }
  }

  const pageDelta = baseline ? current.pageCount - baseline.pageCount : 0
  const residues = []
  const MAX_RESIDUES = 100

  // 1. Body paragraphs
  const sections = doc.getSectionCount()
  for (let sec = 0; sec < sections && residues.length < MAX_RESIDUES; sec++) {
    const pCount = doc.getParagraphCount(sec)
    for (let para = 0; para < pCount && residues.length < MAX_RESIDUES; para++) {
      const text = readBodyText(doc, sec, para)
      if (!text) continue
      for (const hit of findResiduesInText(text, forbidWords, checkPlaceholders)) {
        residues.push({
          where: 'body',
          sec,
          para,
          kind: hit.kind,
          token: hit.token,
          snippet: text.replace(/\s+/g, ' ').trim().slice(0, 60),
        })
        if (residues.length >= MAX_RESIDUES) break
      }
    }
  }

  // 2. Table cells
  const { tables } = tablesOf(doc)
  for (let ti = 0; ti < tables.length && residues.length < MAX_RESIDUES; ti++) {
    const table = tables[ti]
    let grid
    try {
      grid = gridOf(doc, table)
    } catch {
      continue
    }
    for (const cell of grid) {
      if (residues.length >= MAX_RESIDUES) break
      let paraCount = 1
      try {
        const path0 = cellAt(table.path, cell.cell, 0)
        const cnt = doc.getCellParagraphCountByPath?.(table.sec, table.para, JSON.stringify(path0))
        if (Number.isInteger(cnt) && cnt >= 1) paraCount = cnt
      } catch {}
      for (let cp = 0; cp < paraCount && residues.length < MAX_RESIDUES; cp++) {
        const text = readCellText(doc, table.sec, table.para, cellAt(table.path, cell.cell, cp))
        if (!text) continue
        for (const hit of findResiduesInText(text, forbidWords, checkPlaceholders)) {
          residues.push({
            where: 'cell',
            table: ti + 1,
            row: cell.row + 1,
            col: cell.col + 1,
            sec: table.sec,
            para: table.para,
            kind: hit.kind,
            token: hit.token,
            snippet: text.replace(/\s+/g, ' ').trim().slice(0, 60),
          })
          if (residues.length >= MAX_RESIDUES) break
        }
      }
    }
  }

  // 3. Click-here form fields (누름틀)
  if (typeof doc.getFields === 'function') {
    const fields = safeJson(doc.getFields(), [])
    if (Array.isArray(fields)) {
      for (let fi = 0; fi < fields.length && residues.length < MAX_RESIDUES; fi++) {
        const f = fields[fi]
        const text = String(f?.text ?? f?.value ?? '')
        if (!text) continue
        for (const hit of findResiduesInText(text, forbidWords, checkPlaceholders)) {
          residues.push({
            where: 'field',
            field: fi + 1,
            name: String(f?.name ?? ''),
            kind: hit.kind,
            token: hit.token,
            snippet: text.replace(/\s+/g, ' ').trim().slice(0, 60),
          })
          if (residues.length >= MAX_RESIDUES) break
        }
      }
    }
  }

  // 4. Document summary / metadata when available
  if (typeof doc.getDocumentInfo === 'function') {
    const info = safeJson(doc.getDocumentInfo(), null)
    const summaryObj = info?.summary
    if (summaryObj && typeof summaryObj === 'object') {
      for (const [k, v] of Object.entries(summaryObj)) {
        if (typeof v !== 'string' || !v.trim()) continue
        for (const hit of findResiduesInText(v, forbidWords, checkPlaceholders)) {
          residues.push({
            where: 'metadata',
            field: k,
            kind: hit.kind,
            token: hit.token,
            snippet: v.trim().slice(0, 60),
          })
          if (residues.length >= MAX_RESIDUES) break
        }
      }
    }
  }

  return {
    ok: structureDiffs.length === 0 && pageDelta <= 0 && residues.length === 0,
    pageCount: current.pageCount,
    ...(baseline ? { pageDelta } : {}),
    structureOk: structureDiffs.length === 0,
    structureDiffs,
    residueCount: residues.length,
    residues,
  }
}
