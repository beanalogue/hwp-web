const paragraphOf = (pos) => pos.cellPath?.at(-1).cellParaIndex ?? pos.paragraphIndex

const compare = (a, b) =>
  a.sectionIndex - b.sectionIndex || paragraphOf(a) - paragraphOf(b) || a.charOffset - b.charOffset

function textPosition(pos) {
  if (!pos || ![pos.sectionIndex, pos.paragraphIndex, pos.charOffset].every(Number.isSafeInteger)) {
    return null
  }
  const { sectionIndex, paragraphIndex, charOffset } = pos
  const body = { sectionIndex, paragraphIndex, charOffset }
  if (pos.parentParaIndex === undefined) {
    return pos.cellPath?.length || pos.cellIndex !== undefined || pos.isTextBox ? null : body
  }
  const { parentParaIndex, isTextBox } = pos
  const path = pos.cellPath?.length ? pos.cellPath : [pos]
  if (
    !Number.isSafeInteger(parentParaIndex) ||
    !path.every((entry) =>
      [entry.controlIndex, entry.cellIndex, entry.cellParaIndex].every(Number.isSafeInteger),
    )
  )
    return null
  const cellPath = path.map(({ controlIndex, cellIndex, cellParaIndex }) => ({
    controlIndex,
    cellIndex,
    cellParaIndex,
  }))
  return { ...body, parentParaIndex, ...cellPath[0], cellPath, isTextBox }
}

function sameContainer(a, b) {
  if (!a.cellPath && !b.cellPath) return true
  return (
    a.sectionIndex === b.sectionIndex &&
    a.parentParaIndex === b.parentParaIndex &&
    Boolean(a.isTextBox) === Boolean(b.isTextBox) &&
    a.cellPath?.length === b.cellPath?.length &&
    a.cellPath.every((entry, index) => {
      const other = b.cellPath[index]
      return (
        entry.controlIndex === other.controlIndex &&
        entry.cellIndex === other.cellIndex &&
        (index === a.cellPath.length - 1 || entry.cellParaIndex === other.cellParaIndex)
      )
    })
  )
}

function hitText(input, x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  const point = input.pagePointFromClientPoint(x, y)
  if (!point) return null
  const { pageIdx, pageX, pageY } = point
  const position = textPosition(input.wasm.hitTest(pageIdx, pageX, pageY))
  return position && { point, position }
}

/** Inverse of Studio's page hit test, in the iframe viewport's CSS pixels. */
export function mobileClientRect(input, rect) {
  const content = input.container.querySelector('#scroll-content')
  if (!content || !rect) return null
  const origin = content.getBoundingClientRect()
  const zoom = input.viewportManager.getZoom()
  const left = input.virtualScroll.getPageLeftResolved(rect.pageIndex, content.clientWidth)
  const top = input.virtualScroll.getPageOffset(rect.pageIndex)
  return {
    x: origin.left + left + rect.x * zoom,
    y: origin.top + top + rect.y * zoom,
    width: (rect.width ?? 0) * zoom,
    height: rect.height * zoom,
  }
}

function cellArgs(pos) {
  const { sectionIndex, parentParaIndex, cellPath } = pos
  return cellPath.length > 1
    ? [sectionIndex, parentParaIndex, JSON.stringify(cellPath)]
    : [sectionIndex, parentParaIndex, pos.controlIndex, pos.cellIndex]
}

function atParagraph(pos, paragraphIndex, charOffset) {
  const next = { ...pos, paragraphIndex, charOffset }
  if (!pos.cellPath) return next
  const cellPath = pos.cellPath.map((entry, index) =>
    index === pos.cellPath.length - 1 ? { ...entry, cellParaIndex: paragraphIndex } : entry,
  )
  return { ...next, ...cellPath[0], cellPath }
}

function paragraphCount(wasm, pos) {
  if (!pos.cellPath) return wasm.getParagraphCount(pos.sectionIndex)
  const args = cellArgs(pos)
  return pos.cellPath.length > 1
    ? wasm.getCellParagraphCountByPath(...args)
    : wasm.getCellParagraphCount(...args)
}

function paragraphLength(wasm, pos) {
  if (!pos.cellPath) return wasm.getParagraphLength(pos.sectionIndex, pos.paragraphIndex)
  const args = cellArgs(pos)
  return pos.cellPath.length > 1
    ? wasm.getCellParagraphLengthByPath(...args)
    : wasm.getCellParagraphLength(...args, pos.cellParaIndex)
}

function paragraphText(wasm, pos, from, length) {
  if (!pos.cellPath) return wasm.getTextRange(pos.sectionIndex, pos.paragraphIndex, from, length)
  const args = cellArgs(pos)
  return pos.cellPath.length > 1
    ? wasm.getTextInCellByPath(...args, from, length)
    : wasm.getTextInCell(...args, pos.cellParaIndex, from, length)
}

function selectionRects(wasm, start, end, pageHints) {
  const offsets = [paragraphOf(start), start.charOffset, paragraphOf(end), end.charOffset]
  if (!start.cellPath) return wasm.getSelectionRects(start.sectionIndex, ...offsets)
  const args = cellArgs(start)
  return start.cellPath.length > 1
    ? wasm.getSelectionRectsInCellByPath(...args, ...offsets, pageHints)
    : wasm.getSelectionRectsInCell(...args, ...offsets, pageHints)
}

function cursorRect(wasm, pos) {
  if (!pos.cellPath) return wasm.getCursorRect(pos.sectionIndex, pos.paragraphIndex, pos.charOffset)
  const args = cellArgs(pos)
  return pos.cellPath.length > 1
    ? wasm.getCursorRectByPath(...args, pos.charOffset)
    : wasm.getCursorRectInCell(...args, pos.cellParaIndex, pos.charOffset)
}

function textOfRange(wasm, start, end) {
  const lines = []
  for (let section = start.sectionIndex; section <= end.sectionIndex; section += 1) {
    const context = { ...start, sectionIndex: section }
    const first = section === start.sectionIndex ? paragraphOf(start) : 0
    const last = section === end.sectionIndex ? paragraphOf(end) : paragraphCount(wasm, context) - 1
    for (let para = first; para <= last; para += 1) {
      const pos = atParagraph(context, para, 0)
      const from = section === start.sectionIndex && para === first ? start.charOffset : 0
      const to =
        section === end.sectionIndex && para === last ? end.charOffset : paragraphLength(wasm, pos)
      lines.push(to > from ? paragraphText(wasm, pos, from, to - from) : '')
    }
  }
  return lines.join('\n')
}

export function createMobileTextSelection(wordAt) {
  let current = null
  let version = 0

  function remember(input, adjustable, boxes = []) {
    const ordered = input.cursor.getSelectionOrdered()
    const start = textPosition(ordered?.start)
    const end = textPosition(ordered?.end)
    current =
      start && end && sameContainer(start, end) && compare(start, end) < 0
        ? {
            start,
            end,
            adjustable,
            version: ++version,
            generation: input.wasm.documentGeneration,
            first: boxes[0] ?? cursorRect(input.wasm, start),
            last: boxes.at(-1) ?? cursorRect(input.wasm, end),
          }
        : null
  }

  function layout(input) {
    const { adjustable, version, start, end } = current
    const first = mobileClientRect(input, current.first)
    const last = mobileClientRect(input, current.last)
    if (!first || !last) return null
    return {
      version,
      adjustable,
      canEditRange: start.sectionIndex === end.sectionIndex,
      start: { x: first.x, top: first.y, bottom: first.y + first.height },
      end: { x: last.x + last.width, top: last.y, bottom: last.y + last.height },
    }
  }

  function apply(input, start, end, boxes, movingStart = false) {
    const { cursor } = input
    // Repeated table headers can have the same logical range on several pages. Studio
    // uses the endpoints' cursor rectangles as page hints when painting a cell selection.
    if (start.cellPath && boxes.length) {
      const last = boxes.at(-1)
      start = { ...start, cursorRect: boxes[0] }
      end = { ...end, cursorRect: { ...last, x: last.x + last.width } }
    }
    cursor.clearSelection()
    cursor.moveTo(movingStart ? end : start)
    cursor.setAnchor()
    cursor.moveTo(movingStart ? start : end)
    cursor.resetPreferredX()
    input.updateCaret(true)
    remember(input, true, boxes)
    return current && layout(input)
  }

  return function run(services, request) {
    const input = services.getInputHandler?.()
    if (!input || !request) return null
    const mode = input.container.ownerDocument.documentElement.dataset.ieumMobileTextSelection
    if (mode !== 'view' && mode !== 'edit') return null
    const { cursor, wasm } = input
    const ordered = cursor.getSelectionOrdered()
    const start = textPosition(ordered?.start)
    const end = textPosition(ordered?.end)
    if (
      current &&
      (!start ||
        !end ||
        !sameContainer(current.start, start) ||
        !sameContainer(current.end, end) ||
        current.generation !== wasm.documentGeneration ||
        compare(current.start, start) ||
        compare(current.end, end))
    )
      current = null

    if (request.action === 'begin') {
      if (current) {
        cursor.clearSelection()
        input.updateCaret(true)
        current = null
      }
      const hit = hitText(input, request.x, request.y)
      if (!hit) return null
      const { charOffset } = hit.position
      const length = paragraphLength(wasm, hit.position)
      const word = length && wordAt(paragraphText(wasm, hit.position, 0, length), charOffset)
      if (!word) return null
      const first = { ...hit.position, charOffset: word.start }
      const last = { ...hit.position, charOffset: word.end }
      const { pageIdx, pageX, pageY } = hit.point
      const boxes = selectionRects(wasm, first, last, {
        startPageHint: pageIdx,
        endPageHint: pageIdx,
      })
      if (
        !boxes.some(
          (r) =>
            r.pageIndex === pageIdx &&
            pageX >= r.x &&
            pageX <= r.x + r.width &&
            pageY >= r.y &&
            pageY <= r.y + r.height,
        )
      ) {
        return null
      }
      input.exitFootnoteModeForBodyNavigation()
      if (cursor.isInHeaderFooter()) cursor.exitHeaderFooterMode()
      if (cursor.isInCellSelectionMode()) {
        cursor.exitCellSelectionMode()
        input.cellSelectionRenderer?.clear()
      }
      if (cursor.isInPictureObjectSelection()) {
        cursor.exitPictureObjectSelection()
        input.pictureObjectRenderer?.clear()
      }
      if (cursor.isInTableObjectSelection()) {
        cursor.exitTableObjectSelection()
        input.tableObjectRenderer?.clear()
      }
      return apply(input, first, last, boxes)
    }
    if (!current) return null
    switch (request.action) {
      case 'layout':
        return layout(input)
      case 'clear':
        cursor.clearSelection()
        input.updateCaret(true)
        current = null
        return null
      case 'move': {
        if (!current.adjustable) return layout(input)
        const hit = hitText(input, request.x, request.y)
        const movingStart = request.edge === 'start'
        const previous = movingStart ? current.start : current.end
        const previousPage = (movingStart ? current.first : current.last)?.pageIndex
        let targetPage = hit?.point.pageIdx
        let target = hit?.position
        if (!target || !sameContainer(previous, target)) {
          if (!previous.cellPath) return layout(input)
          const para = movingStart ? 0 : paragraphCount(wasm, previous) - 1
          target = atParagraph(previous, para, 0)
          if (!movingStart) target.charOffset = paragraphLength(wasm, target)
          targetPage = previousPage
        }
        if (compare(previous, target) === 0 && previousPage === targetPage) return layout(input)
        const first = movingStart ? target : current.start
        const last = movingStart ? current.end : target
        if (compare(first, last) >= 0) return layout(input)
        const boxes =
          first.sectionIndex !== last.sectionIndex
            ? []
            : selectionRects(wasm, first, last, {
                startPageHint: movingStart ? targetPage : current.first?.pageIndex,
                endPageHint: movingStart ? current.last?.pageIndex : targetPage,
              })
        return apply(input, first, last, boxes, movingStart)
      }
      case 'all':
        input.performSelectAll()
        remember(input, false)
        return current && layout(input)
      case 'text':
        return request.version === current.version
          ? textOfRange(wasm, current.start, current.end)
          : null
      case 'cut':
      case 'paste':
        if (
          mode !== 'edit' ||
          request.version !== current.version ||
          input.isFormMode() ||
          current.start.sectionIndex !== current.end.sectionIndex
        )
          return null
        if (request.action === 'cut') {
          input.performDelete()
        } else {
          if (typeof request.text !== 'string' || !request.text) return null
          const view = input.container.ownerDocument.defaultView
          if (!view?.DataTransfer || !view.ClipboardEvent) return null
          const data = new view.DataTransfer()
          data.setData('text/plain', request.text)
          input.active = true
          input.onPaste(new view.ClipboardEvent('paste', { clipboardData: data, cancelable: true }))
        }
        current = null
        return true
      default:
        return null
    }
  }
}
