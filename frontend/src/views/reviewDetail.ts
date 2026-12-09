/** 审查/报告页面用的台账详情装配，按需加载以保持首屏脚本精简。 */
import type { EntryRow } from '@/data/types'
import {
  adoptedRoundOf,
  captureWithdrawal,
  closedRoundOf,
  pendingRoundsOf,
  reportBasis,
  reportBasisRecord,
  reportRound,
  roundsOfReview,
  withdrawalOf,
} from '@/domain/review-workflow'

export interface ReviewDetail {
  row: EntryRow
  withdrawal?: ReturnType<typeof withdrawalOf>
  rounds: ReturnType<typeof roundsOfReview>
  pending: ReturnType<typeof pendingRoundsOf>
}

export function reviewDetails(rows: EntryRow[]): ReviewDetail[] {
  // 只展示确实进入过退回/受理流程的审查；审核列表本身即可看到状态与结论。
  // 预置数据里已是「已撤回」但没有台账时，首次展开即补一份原轮留档。
  return rows
    .map((row) => {
      if (String(row.status) === '已撤回' && !withdrawalOf(row)) {
        captureWithdrawal(row)
      }
      return {
        row,
        withdrawal: withdrawalOf(row),
        rounds: roundsOfReview(row),
        pending: pendingRoundsOf(row),
      }
    })
    .filter((item) => !!item.withdrawal || item.rounds.length > 0)
}

export interface ReportBasisDetail {
  report: EntryRow
  basis: ReturnType<typeof reportBasis>
  frozen?: ReturnType<typeof reportBasisRecord>
  round?: ReturnType<typeof reportRound>
}

export function reportDetails(rows: EntryRow[]): ReportBasisDetail[] {
  return rows.map((report) => ({
    report,
    basis: reportBasis(report),
    frozen: reportBasisRecord(report),
    round: reportRound(report),
  }))
}

export { adoptedRoundOf, closedRoundOf }
