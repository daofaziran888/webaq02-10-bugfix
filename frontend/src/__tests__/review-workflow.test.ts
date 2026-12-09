// @ts-nocheck
/**
 * 内业审查「退回 → 补正 → 重提」与测绘报告采用依据的流转断言。
 * 覆盖：退回留档、原单只补正一次、一次提交两份完整受理、
 * 采用前/后一轮的差别、报告冻结与重复提交不新增有效通过。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const reviewRow = (over = {}) => ({
  id: 42, status: '已确认', pending: false, abnormal: false,
  '图幅编号': '图420',
  '审查结论': '原轮通过：北坡 17.0m，南坡 16.6m，需核对北坡宗地',
  '审查人员': '王审查', '登记编号': 'REVI-42', '负责人': '李负责', '生效版本': '原方案', '附注': '',
  ...over,
})
const boundaryRows = () => [
  { id: 1, status: '已确认', '界址点号': 'J1', '相邻宗地': '北坡宗地', '边长距离': '17.0', '登记编号': 'BOUN-042', '附注': '原轮北坡', '轮次': '1' },
  { id: 2, status: '已确认', '界址点号': 'J2', '相邻宗地': '南坡宗地', '边长距离': '16.6', '登记编号': 'BOUN-042', '附注': '原轮南坡', '轮次': '1' },
  { id: 3, status: '已确认', '界址点号': 'J1', '相邻宗地': '北坡宗地', '边长距离': '17.2', '登记编号': 'BOUN-042A', '附注': '北坡补正', '轮次': '2' },
  { id: 4, status: '已确认', '界址点号': 'J2', '相邻宗地': '南坡宗地', '边长距离': '16.7', '登记编号': 'BOUN-042B', '附注': '南坡复测', '轮次': '3' },
]
const reportRow = () => ({
  id: 90, status: '草稿', '项目名称': '图420测绘', '完成日期': '2026-12-01',
  '提交单位': '测院', '登记编号': 'REPO-90', '附注': 'REVI-42',
})

let api
let store

beforeEach(async () => {
  store = new Map()
  globalThis.window = {
    localStorage: {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    },
  }
  vi.resetModules()
  api = await import('../api/local-service')
})

const load = (rows) => store.set('survey-field-desk:entries', JSON.stringify(rows))
const rowsOf = async (key) => (await import('../data/local-store')).listRows(key)
const workflow = () => import('../domain/review-workflow')

async function prepareReturned() {
  load({ review: [reviewRow()], boundary: boundaryRows(), report: [reportRow()] })
  expect((await api.runAction('review', 42, '撤回记录')).ok).toBe(true)
}

async function confirmAndAdopt(index) {
  expect((await api.runAction('review', 42, '提交确认')).ok).toBe(true)
  const wf = await workflow()
  const rounds = wf.pendingRoundsOf((await rowsOf('review')).find((row) => row.id === 42))
  expect(rounds).toHaveLength(2)
  expect((await api.adoptReviewReceipt('review', 42, rounds[index].roundId)).ok).toBe(true)
  return rounds[index]
}

describe('内业审查退回后补正与重提', () => {
  it('撤回后直接提交审查不会让未补正的原单回到已确认', async () => {
    await prepareReturned()
    expect((await rowsOf('review'))[0].status).toBe('已撤回')
    expect((await api.runAction('review', 42, '提交审查')).ok).toBe(false)
    expect((await rowsOf('review'))[0].status).toBe('已撤回')
  })

  it('退回留档保留原轮发现的边长差异，旧读数不进入新轮通过说明', async () => {
    await prepareReturned()
    const wf = await workflow()
    const withdrawal = wf.withdrawalOf((await rowsOf('review'))[0])
    expect(withdrawal.conclusion).toContain('17.0')
    expect(withdrawal.differences).toEqual([{ from: '17.0', to: '16.6', diff: 0.4 }])

    await confirmAndAdopt(0)
    const submitted = await api.runAction('review', 42, '提交审查')
    expect(submitted.ok).toBe(true)
    const row = (await rowsOf('review'))[0]
    expect(row.status).toBe('已确认')
    expect(row['审查结论']).not.toContain('17.0')
    expect(row['审查结论']).not.toContain('16.6')
  })

  it('原单只登记一次补正确认', async () => {
    await prepareReturned()
    expect((await api.runAction('review', 42, '提交确认')).ok).toBe(true)
    expect((await api.runAction('review', 42, '提交确认')).ok).toBe(false)
  })

  it('同一次补正提交登记两份完整受理，尚未采用时不能办结', async () => {
    await prepareReturned()
    expect((await api.runAction('review', 42, '提交确认')).ok).toBe(true)
    const wf = await workflow()
    const rounds = wf.pendingRoundsOf((await rowsOf('review'))[0])
    expect(rounds.map((round) => round.lengths.join())).toEqual(['17.2', '16.7'])
    expect(rounds.every((round) => round.accepted)).toBe(true)
    expect((await api.runAction('review', 42, '提交审查')).ok).toBe(false)
  })

  it('采用前一轮只能用于旧边线原方案回查，不能提交新版外业材料', async () => {
    await prepareReturned()
    await confirmAndAdopt(0)
    expect((await api.runAction('review', 42, '提交审查')).ok).toBe(true)
    const wf = await workflow()
    const report = (await rowsOf('report'))[0]
    expect(wf.reportBasis(report).some((basis) => basis.usable)).toBe(false)
    expect((await api.runAction('report', 90, '提交报告')).ok).toBe(false)
  })

  it('采用后一轮可提交新版外业材料，报告冻结实际办结的一轮', async () => {
    await prepareReturned()
    const adopted = await confirmAndAdopt(1)
    expect((await api.runAction('review', 42, '提交审查')).ok).toBe(true)
    const wf = await workflow()
    const report = (await rowsOf('report'))[0]
    expect(wf.reportBasis(report).some((basis) => basis.usable)).toBe(true)
    expect((await api.runAction('report', 90, '提交报告')).ok).toBe(true)
    const frozen = (await rowsOf('report'))[0]
    expect(wf.reportRound(frozen)?.roundId).toBe(adopted.roundId)
    // 已冻结依据不能改换成另一个修订
    expect((await api.adoptReviewReceipt('review', 42, wf.pendingRoundsOf((await rowsOf('review'))[0])[0]?.roundId ?? 'x')).ok).toBe(false)
  })

  it('重复提交不新增第二笔有效通过记录', async () => {
    await prepareReturned()
    await confirmAndAdopt(1)
    expect((await api.runAction('review', 42, '提交审查')).ok).toBe(true)
    expect((await api.runAction('review', 42, '提交审查')).ok).toBe(false)
    const wf = await workflow()
    const passes = JSON.parse(store.get('survey-field-desk:review-flow')).passes
    expect(passes.filter((pass) => pass.reviewKey === 'REVI-42')).toHaveLength(1)
    expect(wf.passCountOf((await rowsOf('review'))[0])).toBe(1)
  })

  it('报告不能把已退回结果当成新的通过', async () => {
    load({
      review: [reviewRow({ status: '已撤回', pending: true, abnormal: true })],
      boundary: boundaryRows(),
      report: [reportRow()],
    })
    expect((await api.runAction('report', 90, '提交报告')).ok).toBe(false)
  })
})
