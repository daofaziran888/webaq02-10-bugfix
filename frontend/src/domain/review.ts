import type { EntryRow } from '@/data/types'
import { listRows } from '@/data/local-store'
import type * as ReviewWorkflow from './review-workflow'
import { reviewWorkflowForModule } from './review-registry'

export const MODULE = 'review'
export const ENTITY = '内业审查'
export const NAME = '内业审查'
export const OPERATION_TERM = "提交审查"
export const FIELDS = ["图幅编号", "审查结论", "审查人员", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["图幅编号", "审查结论", "审查人员"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"提交审查": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}

/** 审查结论统计 */
export function reviewConclusionStats(): Record<string, number> {
  const stats: Record<string, number> = {}
  for (const r of listRows('review')) {
    const conclusion = String(r['审查结论'])
    stats[conclusion] = (stats[conclusion] || 0) + 1
  }
  return stats
}

/**
 * 按图幅编号查找关联的界址记录（退回后优先返回本轮实际受理的材料）。
 * 台账按需加载，避免审查模块本身把整份流转实现带进首屏脚本。
 */
export function reviewLinkedBoundaries(reviewId: number): EntryRow[] {
  const review = listRows('review').find(r => Number(r.id) === reviewId)
  if (!review) return []
  // 已办结轮次只可能在运行时出现；没有台账时退回原有关联口径。
  const workflow = reviewWorkflowForModule()
  if (!workflow) {
    return listRows('boundary').filter((b) =>
      String(review['图幅编号']).includes(String(b['登记编号']).replace('BOUN-', '')),
    )
  }
  const closed = workflow.closedRoundOf(review)
  if (closed) {
    const ids = closed.evidence.map((item) => item.id)
    return listRows('boundary').filter((b) => ids.includes(Number(b.id)))
  }
  const withdrawal = workflow?.withdrawalOf(review)
  if (withdrawal) {
    const ids = withdrawal.evidence.map((item) => item.id)
    return listRows('boundary').filter((b) => ids.includes(Number(b.id)))
  }
  return workflow?.reviewBoundaries(review) ?? []
}

/** 按审查人员统计工作量 */
export function reviewWorkload(): Record<string, number> {
  const workload: Record<string, number> = {}
  for (const r of listRows('review')) {
    const reviewer = String(r['审查人员'])
    workload[reviewer] = (workload[reviewer] || 0) + 1
  }
  return workload
}

/** 审查结论通过率 */
export function reviewPassRate(): { passed: number; failed: number; rate: number } {
  const rows = listRows('review')
  let passed = 0
  let failed = 0
  for (const r of rows) {
    const conclusion = String(r['审查结论'])
    if (conclusion.includes('合格') || conclusion.includes('通过')) passed++
    else failed++
  }
  const total = passed + failed
  return { passed, failed, rate: total > 0 ? passed / total : 0 }
}