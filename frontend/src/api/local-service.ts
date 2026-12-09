import { MODULE_BY_KEY } from '@/data/modules'
import { loadReviewWorkflow } from '@/domain/review-registry'
import { allRows, listRows, resetRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  // 必填字段固定为前三个业务字段，与各领域模块的 validate 口径一致；
  // 这里直接读模块元数据，避免首屏把 18 个领域模块全部打进脚本。
  const missing = meta.fields.slice(0, 3).filter((field) => !values[field]?.trim())
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

export async function runAction(key: string, id: number, action: string): Promise<ActionResult> {
  const meta = moduleMeta(key)
  const target = meta.actionTargets[action]
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const current = rows[index]

  // 内业审查：撤回留档、补正确认与重提都走同一套受理台账，不能靠通用状态跳转。
  if (key === 'review') {
    const result = await reviewAction(current, action)
    if (!result.ok) return result
    const updated: EntryRow = { ...current, ...(result.patch ?? {}), status: target }
    updated.pending = target !== lastStatusOf(meta) && target !== '已确认'
    updated.abnormal = NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb))
    const next = [...rows]
    next[index] = updated
    saveRows(key, next)
    return { ok: true, message: result.message ?? `${meta.entity}已${action}，当前状态「${target}」` }
  }

  // 测绘报告：只能采用实际办结的审查轮次，不能把退回结果当成通过。
  if (key === 'report' && action === '提交报告') {
    const { validateReportSubmission } = await loadReviewWorkflow()
    const check = validateReportSubmission(current)
    if (!check.ok) return { ok: false, message: check.message }
  }

  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    if (!link || listRows(hold.source).some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)
  if (key === 'report' && action === '提交报告') {
    const { captureReportSubmission } = await loadReviewWorkflow()
    captureReportSubmission(next[index])
  }
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

function lastStatusOf(meta: ModuleMeta): string {
  return meta.statuses[meta.statuses.length - 1]
}

interface ReviewActionPatch {
  ok: boolean
  message: string
  patch?: Partial<EntryRow>
}

/** 审查动作的流转校验：退回状态不得直接通过，补正确认只登记一次。 */
async function reviewAction(row: EntryRow, action: string): Promise<ReviewActionPatch> {
  if (action === '撤回记录') {
    const { captureWithdrawal } = await loadReviewWorkflow()
    captureWithdrawal(row)
    return { ok: true, message: '' }
  }
  if (action === '提交确认') {
    const { confirmCorrection } = await loadReviewWorkflow()
    const correction = confirmCorrection(row)
    if (!correction.ok) return { ok: false, message: correction.message }
    return { ok: true, message: '' }
  }
  if (action === '提交审查') {
    const { submitReview } = await loadReviewWorkflow()
    const submitted = submitReview(row)
    if (!submitted.ok) return { ok: false, message: submitted.message }
    if (!submitted.conclusion) return { ok: true, message: submitted.message }
    return {
      ok: true,
      message: submitted.message,
      patch: {
        // 通过说明只写本轮实际受理的材料，旧轮读数不再残留
        审查结论: submitted.conclusion,
        最终回执: submitted.receipt ?? '',
      },
    }
  }
  return { ok: true, message: '' }
}

/** 已办结轮次的回执，供报告核对采用的两侧实测 */
export async function reviewReceipt(key: string, id: number): Promise<string | undefined> {
  const row = listRows(key).find((item) => Number(item.id) === id)
  if (!row) return undefined
  const { closedRoundOf } = await loadReviewWorkflow()
  return closedRoundOf(row)?.roundId
}

/** 采用一份合格受理记录（报告据此提交新版外业材料或原方案回查） */
export async function adoptReviewReceipt(key: string, id: number, roundId: string): Promise<ActionResult> {
  const row = listRows(key).find((item) => Number(item.id) === id)
  if (!row) return { ok: false, message: `没有找到编号为 ${id} 的内业审查` }
  const { adoptRound } = await loadReviewWorkflow()
  const result = adoptRound(row, roundId)
  return { ok: result.ok, message: result.message }
}

/** 台账键，供页面按原图幅/回执核对曾经采用的旧审查 */
export async function reviewFlowKey(row: EntryRow): Promise<string> {
  const { flowKey } = await loadReviewWorkflow()
  return flowKey(row)
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  if (key === 'review' || key === 'report') {
    // 台账跟着示例数据一起回滚，避免重置后仍引用旧回执。
    void loadReviewWorkflow().then((module) => module.resetReviewWorkflow())
  }
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}
