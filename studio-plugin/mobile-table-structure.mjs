/**
 * Mobile page-view table structure editing inside rhwp-studio.
 *
 * Bridges mobile touch table actions (row/col insert & delete, merge, split,
 * equal width/height, touch cell-block selection, delete table) directly to
 * the same PC command dispatcher, nestedTableCommand path proxy, and
 * equalizeTableCells calculations so saved .hwp/.hwpx files match PC results.
 */

import {
  equalizeTableCells,
  innerTableBridge,
  innerTableTarget,
  nestedTableAt,
  nestedTableCommand,
} from './hancom-keys.mjs'
import { mobileClientRect } from './mobile-text-selection.mjs'
import { coveringRange } from './table-sizes.mjs'
import { isTableCellPosition } from './textbox-edit.mjs'

export const MOBILE_TABLE_STATE_EVENT = 'ieum:mobile-table-state'

function tableContext(services) {
  const ih = services?.getInputHandler?.()
  const cursor = ih?.cursor
  if (!ih || !cursor || !services?.wasm) return null
  if (ih.isFormMode?.()) return null
  if (cursor.isInHeaderFooter?.() || cursor.isInFootnote?.()) return null

  const pos = cursor.getPosition?.() ?? ih.getCursorPosition?.()
  const inBlock = cursor.isInCellSelectionMode?.() === true
  const blockCtx = inBlock ? cursor.getCellTableContext?.() : null

  if (!inBlock && !isTableCellPosition(services.wasm, pos)) return null
  if (inBlock && pos?.isTextBox && (blockCtx?.cellPath?.length ?? pos?.cellPath?.length ?? 0) < 2) {
    return null
  }

  const sec = blockCtx?.sec ?? pos?.sectionIndex
  const ppi = blockCtx?.ppi ?? pos?.parentParaIndex
  const ci = blockCtx?.ci ?? pos?.controlIndex
  const cellIndex = pos?.cellIndex
  if (sec === undefined || ppi === undefined || ci === undefined) return null

  const inner = innerTableTarget(ih)
  const bridge = inner ? innerTableBridge(services.wasm, inner) : services.wasm
  return { ih, cursor, pos, inBlock, sec, ppi, ci, cellIndex, inner, bridge }
}

function readBboxes(bridge, sec, ppi, ci) {
  try {
    const boxes = bridge.getTableCellBboxes(sec, ppi, ci)
    return Array.isArray(boxes) ? boxes : []
  } catch {
    return []
  }
}

function boxWidth(box) {
  return box.w ?? box.width ?? 0
}

function boxHeight(box) {
  return box.h ?? box.height ?? 0
}

function rangeBoundsInViewport(ih, bboxes, range) {
  if (!range || !bboxes.length) return null
  const covered = coveringRange(bboxes, range)
  let left = Number.POSITIVE_INFINITY
  let top = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  let matched = false
  for (const box of bboxes) {
    const lastRow = box.row + Math.max(1, box.rowSpan || 1) - 1
    const lastCol = box.col + Math.max(1, box.colSpan || 1) - 1
    if (
      box.row > covered.endRow ||
      lastRow < covered.startRow ||
      box.col > covered.endCol ||
      lastCol < covered.startCol
    ) {
      continue
    }
    const client = mobileClientRect(ih, {
      pageIndex: box.pageIndex ?? 0,
      x: box.x,
      y: box.y,
      width: boxWidth(box),
      height: boxHeight(box),
    })
    if (!client) continue
    matched = true
    left = Math.min(left, client.x)
    top = Math.min(top, client.y)
    right = Math.max(right, client.x + client.width)
    bottom = Math.max(bottom, client.y + client.height)
  }
  return matched ? { left, top, right, bottom } : null
}

/**
 * Reads the current editable table state for the mobile host, or null when the
 * caret is outside an editable table (body, text box itself, header/footer,
 * footnote, or form mode).
 */
export function readMobileTableState(services) {
  const ctx = tableContext(services)
  if (!ctx) return null
  const { ih, cursor, inBlock, sec, ppi, ci, cellIndex, bridge } = ctx
  let dims
  let info
  try {
    dims = bridge.getTableDimensions(sec, ppi, ci)
    if (cellIndex !== undefined) {
      info = bridge.getCellInfo(sec, ppi, ci, cellIndex)
    }
  } catch {
    return null
  }
  if (!dims || !Number.isFinite(dims.rowCount) || !Number.isFinite(dims.colCount)) return null
  const range = inBlock ? (cursor.getSelectedCellRange?.() ?? null) : null
  const row = info?.row ?? range?.startRow ?? 0
  const col = info?.col ?? range?.startCol ?? 0
  const rowSpan = Math.max(1, info?.rowSpan || 1)
  const colSpan = Math.max(1, info?.colSpan || 1)
  const hasMultiCellSelection = Boolean(
    range && (range.startRow !== range.endRow || range.startCol !== range.endCol),
  )
  const bboxes = inBlock && range ? readBboxes(bridge, sec, ppi, ci) : []
  const selectionBounds = inBlock && range ? rangeBoundsInViewport(ih, bboxes, range) : null
  return {
    inTable: true,
    row,
    col,
    rowSpan,
    colSpan,
    rowCount: dims.rowCount,
    colCount: dims.colCount,
    isMergedCell: rowSpan > 1 || colSpan > 1,
    inCellSelectionMode: inBlock,
    selectionRange: range
      ? {
          startRow: range.startRow,
          startCol: range.startCol,
          endRow: range.endRow,
          endCol: range.endCol,
        }
      : null,
    hasMultiCellSelection,
    isNested: nestedTableAt(ih) !== null,
    selectionBounds,
  }
}

function clampedCellAfterDelete(
  wasm,
  sec,
  ppi,
  ci,
  origRow,
  origCol,
  rowCount,
  colCount,
  cellPath,
) {
  if (rowCount <= 0 || colCount <= 0) return null
  const row = Math.min(origRow, rowCount - 1)
  const col = Math.min(origCol, colCount - 1)
  const bboxes = readBboxes(wasm, sec, ppi, ci)
  const hit = bboxes.find(
    (b) =>
      row >= b.row &&
      row < b.row + Math.max(1, b.rowSpan || 1) &&
      col >= b.col &&
      col < b.col + Math.max(1, b.colSpan || 1),
  )
  const cellIndex = hit ? hit.cellIdx : 0
  return {
    cellIndex,
    cellParaIndex: 0,
    paragraphIndex: 0,
    cellPath: cellPath?.map((entry, index) =>
      index === cellPath.length - 1 ? { ...entry, cellIndex, cellParaIndex: 0 } : { ...entry },
    ),
  }
}

function findCellAtClientPoint(ih, bboxes, x, y, nearestFallback = false) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !bboxes.length) return null
  const point = ih.pagePointFromClientPoint?.(x, y)
  if (!point) return null
  const { pageIdx, pageX, pageY } = point
  const onPage = bboxes.filter((b) => (b.pageIndex ?? 0) === pageIdx)
  const candidates = onPage.length ? onPage : bboxes
  const direct = candidates.find(
    (b) =>
      pageX >= b.x && pageX <= b.x + boxWidth(b) && pageY >= b.y && pageY <= b.y + boxHeight(b),
  )
  if (direct || !nearestFallback) return direct ?? null
  let best = null
  let bestDist = Number.POSITIVE_INFINITY
  for (const b of candidates) {
    const bw = boxWidth(b)
    const bh = boxHeight(b)
    const dx = pageX < b.x ? b.x - pageX : pageX > b.x + bw ? pageX - (b.x + bw) : 0
    const dy = pageY < b.y ? b.y - pageY : pageY > b.y + bh ? pageY - (b.y + bh) : 0
    const dist = dx * dx + dy * dy
    if (dist < bestDist) {
      bestDist = dist
      best = b
    }
  }
  return best
}

function exitBlockIfActive(ih, cursor) {
  if (!cursor.isInCellSelectionMode?.()) return
  if (typeof ih.exitCellSelectionMode === 'function') {
    ih.exitCellSelectionMode()
  } else {
    cursor.exitCellSelectionMode?.()
    ih.cellSelectionRenderer?.clear?.()
  }
}

function readCellCount(bridge, sec, ppi, ci) {
  try {
    const dims = bridge.getTableDimensions(sec, ppi, ci)
    return Number.isFinite(dims?.cellCount) ? dims.cellCount : null
  } catch {
    return null
  }
}

function tablePathDepth(services) {
  const ctx = tableContext(services)
  if (!ctx) return 0
  return Math.max(1, ctx.pos?.cellPath?.length ?? 1)
}

function dispatchCommand(ih, commandId) {
  if (!ih.dispatcher?.dispatch) return false
  if (ih.dispatcher.isEnabled && !ih.dispatcher.isEnabled(commandId)) return false
  const result = ih.dispatcher.dispatch(commandId)
  return result !== false
}

function runMultiDelete(services, kind, range) {
  const commandId = kind === 'row' ? 'table:delete-row' : 'table:delete-col'
  const wrapped = nestedTableCommand(commandId, services)
  if (wrapped === false) return { ok: false, reason: 'nested_refused' }
  const target = wrapped ?? services
  const ih = target.getInputHandler()
  const pos = ih.getCursorPosition()
  const blockCtx = ih.cursor.getCellTableContext?.()
  const sec = blockCtx?.sec ?? pos.sectionIndex
  const ppi = blockCtx?.ppi ?? pos.parentParaIndex
  const ci = blockCtx?.ci ?? pos.controlIndex
  if (ppi === undefined || ci === undefined) return { ok: false, reason: 'not_in_table' }

  const bodyPos = { sectionIndex: sec, paragraphIndex: ppi, charOffset: 0 }
  const selection = ih.cursor.captureCellSelection?.() ?? null
  try {
    ih.executeOperation({
      kind: 'snapshot',
      operationType: kind === 'row' ? 'deleteTableRow' : 'deleteTableColumn',
      operation: (wasm) => {
        let last = null
        if (kind === 'row') {
          for (let r = range.endRow; r >= range.startRow; r -= 1) {
            last = wasm.deleteTableRow(sec, ppi, ci, r)
            if (!last?.ok) throw new Error('failed to delete table row')
          }
        } else {
          for (let c = range.endCol; c >= range.startCol; c -= 1) {
            last = wasm.deleteTableColumn(sec, ppi, ci, c)
            if (!last?.ok) throw new Error('failed to delete table column')
          }
        }
        const corrected =
          last &&
          clampedCellAfterDelete(
            wasm,
            sec,
            ppi,
            ci,
            range.startRow,
            range.startCol,
            last.rowCount,
            last.colCount,
            pos.cellPath,
          )
        if (!corrected) return bodyPos
        return { ...pos, charOffset: 0, ...corrected }
      },
      selectionBefore: selection ? { mode: 'cellBlock', state: selection } : null,
    })
  } catch {
    return { ok: false, reason: 'failed' }
  }
  exitBlockIfActive(ih, ih.cursor)
  ih.updateCaret?.(true)
  return { ok: true }
}

function runSplitCells(services, request) {
  const nRows = Number(request.rows)
  const mCols = Number(request.cols)
  const equalHeight = Boolean(request.equalHeight)
  const mergeFirst = Boolean(request.mergeFirst)
  if (
    !Number.isInteger(nRows) ||
    !Number.isInteger(mCols) ||
    nRows < 1 ||
    nRows > 256 ||
    mCols < 1 ||
    mCols > 256 ||
    (nRows === 1 && mCols === 1)
  ) {
    return { ok: false, reason: 'invalid_split' }
  }

  const wrapped = nestedTableCommand('table:cell-split', services)
  if (wrapped === false) return { ok: false, reason: 'nested_refused' }
  const target = wrapped ?? services
  const ih = target.getInputHandler()
  const pos = ih.getCursorPosition()
  if (
    pos.parentParaIndex === undefined ||
    pos.controlIndex === undefined ||
    pos.cellIndex === undefined
  ) {
    return { ok: false, reason: 'not_in_table' }
  }
  const range = ih.cursor.isInCellSelectionMode?.() ? ih.cursor.getSelectedCellRange?.() : null
  const tableCtx = ih.cursor.getCellTableContext?.()
  const isMultiCell = Boolean(
    range && tableCtx && (range.startRow !== range.endRow || range.startCol !== range.endCol),
  )
  let cellInfo
  try {
    cellInfo = target.wasm.getCellInfo(
      pos.sectionIndex,
      pos.parentParaIndex,
      pos.controlIndex,
      pos.cellIndex,
    )
  } catch {
    return { ok: false, reason: 'not_in_table' }
  }
  const canMergeFirst = !isMultiCell && (cellInfo.rowSpan > 1 || cellInfo.colSpan > 1)
  try {
    ih.executeOperation({
      kind: 'snapshot',
      operationType: 'splitTableCell',
      operation: (wasm) => {
        if (isMultiCell && range && tableCtx) {
          const res = wasm.splitTableCellsInRange(
            tableCtx.sec,
            tableCtx.ppi,
            tableCtx.ci,
            range.startRow,
            range.startCol,
            range.endRow,
            range.endCol,
            nRows,
            mCols,
            equalHeight,
          )
          if (res && res.ok === false) throw new Error('failed to split cell range')
        } else {
          const res = wasm.splitTableCellInto(
            pos.sectionIndex,
            pos.parentParaIndex,
            pos.controlIndex,
            cellInfo.row,
            cellInfo.col,
            nRows,
            mCols,
            equalHeight,
            canMergeFirst && mergeFirst,
          )
          if (res && res.ok === false) throw new Error('failed to split cell')
        }
        return pos
      },
    })
  } catch {
    return { ok: false, reason: 'failed' }
  }
  if (isMultiCell) exitBlockIfActive(ih, ih.cursor)
  return { ok: true }
}

/**
 * Creates the command runner for mobile table structure actions.
 */
export function createMobileTableStructure() {
  return function run(services, request) {
    if (!request || typeof request !== 'object') {
      return { ok: false, reason: 'invalid_request', state: readMobileTableState(services) }
    }
    if (request.action === 'layout' || request.action === 'read') {
      return { ok: true, state: readMobileTableState(services) }
    }
    const ctx = tableContext(services)
    if (!ctx) {
      return { ok: false, reason: 'not_in_table', state: null }
    }
    const { ih, cursor, inBlock, sec, ppi, ci, bridge } = ctx
    const stateBefore = readMobileTableState(services)
    if (!stateBefore) {
      return { ok: false, reason: 'not_in_table', state: null }
    }

    switch (request.action) {
      case 'insertRowAbove':
      case 'insertRowBelow': {
        const commandId =
          request.action === 'insertRowAbove' ? 'table:insert-row-above' : 'table:insert-row-below'
        const dispatched = dispatchCommand(ih, commandId)
        const stateAfter = readMobileTableState(services)
        const ok = Boolean(
          dispatched && stateAfter !== null && stateAfter.rowCount > stateBefore.rowCount,
        )
        if (ok && cursor.isInCellSelectionMode?.()) ih.updateCellSelection?.()
        return { ok, reason: ok ? undefined : 'failed', state: stateAfter }
      }

      case 'insertColLeft':
      case 'insertColRight': {
        const commandId =
          request.action === 'insertColLeft' ? 'table:insert-col-left' : 'table:insert-col-right'
        const dispatched = dispatchCommand(ih, commandId)
        const stateAfter = readMobileTableState(services)
        const ok = Boolean(
          dispatched && stateAfter !== null && stateAfter.colCount > stateBefore.colCount,
        )
        if (ok && cursor.isInCellSelectionMode?.()) ih.updateCellSelection?.()
        return { ok, reason: ok ? undefined : 'failed', state: stateAfter }
      }

      case 'deleteRow': {
        const range = stateBefore.selectionRange
        const span = range ? range.endRow - range.startRow + 1 : 1
        if (stateBefore.rowCount <= 1 || span >= stateBefore.rowCount) {
          return { ok: false, reason: 'last_row', state: stateBefore }
        }
        if (inBlock && range && span > 1) {
          const res = runMultiDelete(services, 'row', range)
          return { ...res, state: readMobileTableState(services) }
        }
        if (inBlock) exitBlockIfActive(ih, cursor)
        const dispatched = dispatchCommand(ih, 'table:delete-row')
        const stateAfter = readMobileTableState(services)
        const ok = Boolean(
          dispatched && stateAfter !== null && stateAfter.rowCount < stateBefore.rowCount,
        )
        return { ok, reason: ok ? undefined : 'failed', state: stateAfter }
      }

      case 'deleteCol': {
        const range = stateBefore.selectionRange
        const span = range ? range.endCol - range.startCol + 1 : 1
        if (stateBefore.colCount <= 1 || span >= stateBefore.colCount) {
          return { ok: false, reason: 'last_col', state: stateBefore }
        }
        if (inBlock && range && span > 1) {
          const res = runMultiDelete(services, 'col', range)
          return { ...res, state: readMobileTableState(services) }
        }
        if (inBlock) exitBlockIfActive(ih, cursor)
        const dispatched = dispatchCommand(ih, 'table:delete-col')
        const stateAfter = readMobileTableState(services)
        const ok = Boolean(
          dispatched && stateAfter !== null && stateAfter.colCount < stateBefore.colCount,
        )
        return { ok, reason: ok ? undefined : 'failed', state: stateAfter }
      }

      case 'deleteTable': {
        const depthBefore = Math.max(1, ctx.pos?.cellPath?.length ?? 1)
        if (inBlock) exitBlockIfActive(ih, cursor)
        const dispatched = dispatchCommand(ih, 'table:delete')
        const stateAfter = readMobileTableState(services)
        const depthAfter = tablePathDepth(services)
        const ok = Boolean(dispatched && (stateAfter === null || depthAfter < depthBefore))
        return { ok, reason: ok ? undefined : 'failed', state: stateAfter }
      }

      case 'mergeCells': {
        if (!stateBefore.inCellSelectionMode || !stateBefore.hasMultiCellSelection) {
          return { ok: false, reason: 'need_multi_cells', state: stateBefore }
        }
        const cellsBefore = readCellCount(bridge, sec, ppi, ci)
        const dispatched = dispatchCommand(ih, 'table:cell-merge')
        const stateAfter = readMobileTableState(services)
        const cellsAfter = readCellCount(bridge, sec, ppi, ci)
        const merged =
          cellsBefore !== null && cellsAfter !== null
            ? cellsAfter < cellsBefore
            : Boolean(
                stateAfter &&
                (stateAfter.rowSpan > stateBefore.rowSpan ||
                  stateAfter.colSpan > stateBefore.colSpan ||
                  (stateAfter.isMergedCell && !stateBefore.isMergedCell)),
              )
        const ok = Boolean(dispatched && merged)
        return { ok, reason: ok ? undefined : 'failed', state: stateAfter }
      }

      case 'splitCells': {
        const res = runSplitCells(services, request)
        return { ...res, state: readMobileTableState(services) }
      }

      case 'equalWidth':
      case 'equalHeight': {
        const axis = request.action === 'equalHeight' ? 'height' : 'width'
        const commandId = axis === 'height' ? 'table:cell-height-equal' : 'table:cell-width-equal'
        const wrapped = nestedTableCommand(commandId, services)
        if (wrapped === false) {
          return { ok: false, reason: 'nested_refused', state: stateBefore }
        }
        let refusal = null
        const ok = equalizeTableCells(wrapped ?? services, axis, false, (code) => {
          refusal = code
        })
        return {
          ok,
          reason: ok ? undefined : (refusal ?? 'no_change'),
          state: readMobileTableState(services),
        }
      }

      case 'enterCellSelect': {
        if (!cursor.isInCellSelectionMode?.()) {
          const entered = cursor.enterCellSelectionMode?.()
          if (!entered) {
            return { ok: false, reason: 'cannot_select', state: stateBefore }
          }
          cursor.advanceCellSelectionPhase?.()
        }
        ih.textarea?.blur?.()
        ih.updateCellSelection?.()
        return { ok: true, state: readMobileTableState(services) }
      }

      case 'exitCellSelect': {
        exitBlockIfActive(ih, cursor)
        ih.updateCaret?.(true)
        return { ok: true, state: readMobileTableState(services) }
      }

      case 'selectScope': {
        if (!cursor.isInCellSelectionMode?.()) {
          const entered = cursor.enterCellSelectionMode?.()
          if (!entered) {
            return { ok: false, reason: 'cannot_select', state: stateBefore }
          }
          cursor.advanceCellSelectionPhase?.()
        }
        const { row, col, rowSpan, colSpan, rowCount, colCount } = stateBefore
        switch (request.scope) {
          case 'cell':
            cursor.setCellSelectionAnchor?.(row, col)
            if (rowSpan > 1 || colSpan > 1) {
              cursor.setCellSelectionFocus?.(row + rowSpan - 1, col + colSpan - 1)
            }
            break
          case 'row':
            cursor.setCellSelectionAnchor?.(row, 0)
            cursor.setCellSelectionFocus?.(row + rowSpan - 1, colCount - 1)
            break
          case 'col':
            cursor.setCellSelectionAnchor?.(0, col)
            cursor.setCellSelectionFocus?.(rowCount - 1, col + colSpan - 1)
            break
          case 'table':
            cursor.setCellSelectionAnchor?.(0, 0)
            cursor.setCellSelectionFocus?.(rowCount - 1, colCount - 1)
            break
          default:
            return { ok: false, reason: 'invalid_scope', state: readMobileTableState(services) }
        }
        ih.textarea?.blur?.()
        ih.updateCellSelection?.()
        return { ok: true, state: readMobileTableState(services) }
      }

      case 'extendCellAt': {
        if (!cursor.isInCellSelectionMode?.()) {
          return { ok: false, reason: 'not_in_cell_selection', state: stateBefore }
        }
        const bboxes = readBboxes(bridge, sec, ppi, ci)
        const edge = request.edge === 'start' || request.edge === 'end' ? request.edge : 'tap'
        const hit = findCellAtClientPoint(ih, bboxes, request.x, request.y, edge !== 'tap')
        if (!hit) {
          return { ok: false, reason: 'outside_table', state: stateBefore }
        }
        const currentRange = stateBefore.selectionRange ?? {
          startRow: stateBefore.row,
          startCol: stateBefore.col,
          endRow: stateBefore.row,
          endCol: stateBefore.col,
        }
        if (edge === 'start') {
          cursor.setCellSelectionAnchor?.(currentRange.endRow, currentRange.endCol)
          cursor.setCellSelectionFocus?.(hit.row, hit.col)
        } else if (edge === 'end') {
          cursor.setCellSelectionAnchor?.(currentRange.startRow, currentRange.startCol)
          cursor.setCellSelectionFocus?.(
            hit.row + Math.max(1, hit.rowSpan || 1) - 1,
            hit.col + Math.max(1, hit.colSpan || 1) - 1,
          )
        } else {
          cursor.setCellSelectionFocus?.(hit.row, hit.col)
        }
        ih.updateCellSelection?.()
        return { ok: true, state: readMobileTableState(services) }
      }

      default:
        return { ok: false, reason: 'unknown_action', state: stateBefore }
    }
  }
}
