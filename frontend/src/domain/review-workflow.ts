/**
 * 内业审查「退回 → 补正 → 重提」流转台账。
 *
 * 记录行本身只保留当前状态；历史轮次的结论、界址实测读数与受理回执存放在
 * 单独台账 survey-field-desk:review-flow。这样：
 * - 撤回时原轮发现的边长差异留档，不被新读数抹掉；
 * - 新轮的通过说明只引用实际受理并办结的一轮，旧读数不会残留；
 * - 同一次补正确认可以遇到多份完整受理记录，等待审查人采用其中一份；
 * - 报告只能使用真正办结且正式采用的一轮，退回结果没有通过资格。
 */
import { listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { installReviewWorkflow } from './review-registry'

const FLOW_KEY = 'survey-field-desk:review-flow'

export interface EvidenceRef {
  id: number
  point: string
  parcel: string
  length: string
  status: string
}

export type RoundMode = 'legacy-recheck' | 'new-materials'

export interface AcceptedRound {
  roundId: string
  reviewKey: string
  reviewId: number
  sequence: number
  kind: 'original' | 'correction' | 'remeasure'
  /** 受理轮次/回执标记，用于区分同一次提交里的两份完整受理 */
  token: string
  evidence: EvidenceRef[]
  lengths: string[]
  parcels: string[]
  /** 全部界址材料均已确认才算完整受理 */
  accepted: boolean
  /** 是否已经用这一轮办结审查 */
  closed: boolean
  /** 是否被正式采用 */
  adopted: boolean
  mode: RoundMode
  at: string
}

export interface LengthDifference {
  from: string
  to: string
  diff: number
}

export interface WithdrawalSnapshot {
  reviewKey: string
  reviewId: number
  /** 原退回轮次的回执编号 */
  originalRoundId: string
  /** 退回时的原结论，原轮发现的边长差异随附 */
  conclusion: string
  evidence: EvidenceRef[]
  lengths: string[]
  differences: LengthDifference[]
  at: string
  /** 原单只允许登记一次补正确认 */
  corrected: boolean
  correctionRoundIds?: string[]
  /** 正式采用的一轮；办结后不得改换成另一个修订 */
  adoptedRoundId?: string
}

interface PassRecord {
  reviewKey: string
  roundId: string
  reviewId: number
  at: string
}

interface ReportBasisRecord {
  reportId: number
  reportKey: string
  reviewKey: string
  roundId: string
  mode: RoundMode
  at: string
}

interface FlowLedger {
  withdrawals: WithdrawalSnapshot[]
  rounds: AcceptedRound[]
  passes: PassRecord[]
  reportBases: ReportBasisRecord[]
}

function emptyLedger(): FlowLedger {
  return { withdrawals: [], rounds: [], passes: [], reportBases: [] }
}

let cache: FlowLedger | null = null

function hasStorage(): boolean {
  return typeof window !== 'undefined' && !!window.localStorage
}

function readLedger(): FlowLedger {
  if (cache) return cache
  if (!hasStorage()) {
    cache = emptyLedger()
    return cache
  }
  const raw = window.localStorage.getItem(FLOW_KEY)
  if (!raw) {
    cache = emptyLedger()
    return cache
  }
  try {
    const parsed = JSON.parse(raw) as Partial<FlowLedger>
    cache = {
      withdrawals: Array.isArray(parsed.withdrawals) ? parsed.withdrawals : [],
      rounds: Array.isArray(parsed.rounds) ? parsed.rounds : [],
      passes: Array.isArray(parsed.passes) ? parsed.passes : [],
      reportBases: Array.isArray(parsed.reportBases) ? parsed.reportBases : [],
    }
  } catch {
    cache = emptyLedger()
  }
  return cache
}

function writeLedger(ledger: FlowLedger): void {
  cache = ledger
  if (hasStorage()) window.localStorage.setItem(FLOW_KEY, JSON.stringify(ledger))
}

export function resetReviewWorkflow(): void {
  cache = emptyLedger()
  if (hasStorage()) window.localStorage.removeItem(FLOW_KEY)
}

const stamp = () => new Date().toISOString()

/** 同一原单的台账键：优先登记编号，其次图幅编号 */
export function flowKey(row: EntryRow): string {
  const reg = String(row['登记编号'] ?? '').trim()
  const plate = String(row['图幅编号'] ?? '').trim()
  return reg || plate || `REVI-${row.id}`
}

function tokens(text: unknown): string[] {
  return (String(text ?? '').match(/[0-9]+/g) ?? []).map((n) => String(Number(n)))
}

/** 与审查相关的界址记录：沿用原图幅/登记关联口径，并补充相邻宗地与数字代号比对 */
export function reviewBoundaries(review: EntryRow): EntryRow[] {
  const boundaries = listRows('boundary')
  const plate = String(review['图幅编号'] ?? '')
  const reg = String(review['登记编号'] ?? '')
  const conclusion = String(review['审查结论'] ?? '')
  const own = new Set([...tokens(plate), ...tokens(reg)])
  return boundaries.filter((b) => {
    const bReg = String(b['登记编号'] ?? '')
    const bPoint = String(b['界址点号'] ?? '')
    if (plate && bReg && plate.includes(bReg.replace('BOUN-', ''))) return true
    if (reg && bReg && reg === bReg) return true
    const parcel = String(b['相邻宗地'] ?? '')
    if (parcel && conclusion.includes(parcel)) return true
    const foreign = [...tokens(bReg), ...tokens(bPoint)]
    return foreign.some((t) => own.has(t))
  })
}

function evidenceOf(row: EntryRow): EvidenceRef {
  return {
    id: Number(row.id),
    point: String(row['界址点号'] ?? ''),
    parcel: String(row['相邻宗地'] ?? ''),
    length: String(row['边长距离'] ?? ''),
    status: String(row.status),
  }
}

/**
 * 界址材料的轮次标记。显式轮次字段优先，其次从附注/生效版本/登记编号里
 * 识别「第N轮、补正N、复测N、回执N」等标注。带说明文字但无数字回执时，
 * 用该说明本身作为标记，避免把同一次提交里的两份受理合并。
 */
export function roundToken(row: EntryRow): string {
  for (const field of ['轮次', '受理轮次', '批次', '受理编号', '回执编号']) {
    const value = String(row[field] ?? '').trim()
    if (value) return value
  }
  const text = [row['附注'], row['生效版本'], row['登记编号']].join(' ')
  const match = text.match(/(?:第\s*(\d+)\s*轮|轮次\s*(\d+)|补正\s*(\d+)|复测\s*(\d+)|回执\s*(\d+)|R\s*(\d+))/i)
  if (match) {
    const serial = match.slice(1).find((part) => part !== undefined)
    return serial ? String(Number(serial)) : '本轮'
  }
  if (/(补正|复测|受理|回执)/.test(text) && String(row['附注'] ?? '').trim()) {
    return String(row['附注']).trim()
  }
  // 仍无轮次标记时，登记编号在基础代号之后的字母后缀也算一份独立受理
  // （如 BOUN-042A / BOUN-042B 分别对应北坡补正与南坡复测）。
  const reg = String(row['登记编号'] ?? '').trim()
  const suffix = reg.match(/^[^\d]*(\d+)([A-Za-z][^\s]*)$/)
  if (suffix) return `${suffix[1]}${suffix[2].toUpperCase()}`
  return '本轮'
}

export interface EvidenceGroup {
  token: string
  rows: EntryRow[]
  evidence: EvidenceRef[]
  lengths: string[]
  parcels: string[]
  accepted: boolean
}

/**
 * 当前轮（未被退回、未排除）的界址材料，按轮次分组。
 * exclude 里同号且读数未变的记录视为原轮留档；同号但读数已变则是补正后的新材料。
 */
export function currentEvidenceGroups(
  review: EntryRow,
  exclude: EvidenceRef[] = [],
): EvidenceGroup[] {
  const excluded = new Map(exclude.map((item) => [item.id, item.length]))
  const rows = reviewBoundaries(review).filter((b) => {
    if (String(b.status) === '已撤回') return false
    const original = excluded.get(Number(b.id))
    if (original === undefined) return true
    return original !== String(b['边长距离'] ?? '')
  })
  const groups = new Map<string, EntryRow[]>()
  for (const row of rows) {
    const token = roundToken(row)
    const list = groups.get(token) ?? []
    list.push(row)
    groups.set(token, list)
  }
  return [...groups.entries()].map(([token, list]) => {
    const evidence = list.map(evidenceOf)
    const lengths = [...new Set(evidence.map((item) => item.length).filter(Boolean))]
    return {
      token,
      rows: list,
      evidence,
      lengths,
      parcels: [...new Set(evidence.map((item) => item.parcel).filter(Boolean))],
      accepted: list.every((row) => String(row.status) === '已确认'),
    }
  })
}

function lengthDifferences(lengths: string[]): LengthDifference[] {
  const pairs: LengthDifference[] = []
  const values = lengths.map((length) => ({ raw: length, value: parseFloat(length) }))
  for (let i = 0; i < values.length; i++) {
    for (let j = i + 1; j < values.length; j++) {
      if (isNaN(values[i].value) || isNaN(values[j].value)) continue
      // 读数差是「原轮发现的边长差异」，按一位小数展示
      pairs.push({
        from: values[i].raw,
        to: values[j].raw,
        diff: Number(Math.abs(values[i].value - values[j].value).toFixed(1)),
      })
    }
  }
  return pairs
}

function withdrawalFor(reviewKey: string): WithdrawalSnapshot | undefined {
  return [...readLedger().withdrawals].reverse().find((item) => item.reviewKey === reviewKey)
}

function roundsFor(reviewKey: string): AcceptedRound[] {
  return readLedger().rounds.filter((round) => round.reviewKey === reviewKey)
}

function candidateRounds(reviewKey: string): AcceptedRound[] {
  return roundsFor(reviewKey).filter((round) => round.kind !== 'original')
}

function nextRoundId(reviewKey: string, token: string): string {
  const used = roundsFor(reviewKey).length
  const clean = token.replace(/[^\dA-Za-z]/g, '') || 'C'
  return `RV-${reviewKey}-${clean}-${used + 1}`
}

function pushOriginalRound(
  ledger: FlowLedger,
  snapshot: WithdrawalSnapshot,
): void {
  ledger.rounds.push({
    roundId: snapshot.originalRoundId,
    reviewKey: snapshot.reviewKey,
    reviewId: snapshot.reviewId,
    sequence: roundsFor(snapshot.reviewKey).length,
    kind: 'original',
    token: '原退回轮次',
    evidence: snapshot.evidence,
    lengths: snapshot.lengths,
    parcels: [...new Set(snapshot.evidence.map((item) => item.parcel).filter(Boolean))],
    accepted: false,
    closed: false,
    adopted: false,
    mode: 'legacy-recheck',
    at: snapshot.at,
  })
}

/** 原轮材料：与退回时结论里写明的实测读数一致的界址记录 */
function originalEvidence(review: EntryRow): EntryRow[] {
  // 同一次补正提交里若已混入带轮次标记的新材料，未标记的那一组就是原轮。
  const groups = currentEvidenceGroups(review)
  const unmarked = groups.length > 1 ? groups.find((group) => group.token === '本轮') : undefined
  if (unmarked) return unmarked.rows

  // 否则按退回结论里写明的实测读数对照界址记录。
  const linked = reviewBoundaries(review)
  const conclusion = String(review['审查结论'] ?? '')
  const quoted = [...conclusion.matchAll(/[0-9]+(?:\.[0-9]+)?/g)].map((match) => match[0])
  const matched = linked.filter((row) => quoted.includes(String(row['边长距离'] ?? '').trim()))
  const source = matched.length ? matched : linked
  const confirmed = source.filter((row) => String(row.status) === '已确认')
  return confirmed.length ? confirmed : source
}

/**
 * 撤回：保存原轮结论与实测边长差异。原退回轮次仅作为留档，
 * 不具备通过资格，也不进入之后本轮通过说明。
 */
export function captureWithdrawal(review: EntryRow): WithdrawalSnapshot {
  const reviewKey = flowKey(review)
  const ledger = readLedger()
  const source = originalEvidence(review)

  const evidence = source.map(evidenceOf)
  const lengths = [...new Set(evidence.map((item) => item.length).filter(Boolean))]

  const existing = ledger.withdrawals.find(
    (item) =>
      item.reviewKey === reviewKey &&
      !item.corrected &&
      item.conclusion === String(review['审查结论'] ?? ''),
  )
  if (existing) return existing

  const snapshot: WithdrawalSnapshot = {
    reviewKey,
    reviewId: Number(review.id),
    originalRoundId: `RV-${reviewKey}-O-${ledger.withdrawals.filter((w) => w.reviewKey === reviewKey).length + 1}`,
    conclusion: String(review['审查结论'] ?? ''),
    evidence,
    lengths,
    differences: lengthDifferences(lengths),
    at: stamp(),
    corrected: false,
  }
  ledger.withdrawals.push(snapshot)
  pushOriginalRound(ledger, snapshot)
  writeLedger(ledger)
  return snapshot
}

/**
 * 预置数据里已是「已撤回」但没有台账时，补一份原轮留档。
 * 若当前材料同时带有未标记与补正/复测标记，未标记的那一组视为原轮。
 */
function ensureWithdrawal(review: EntryRow): WithdrawalSnapshot {
  const reviewKey = flowKey(review)
  const existing = withdrawalFor(reviewKey)
  if (existing) return existing

  const groups = currentEvidenceGroups(review)
  const original = groups.length > 1 && groups.some((group) => group.token === '本轮')
    ? groups.find((group) => group.token === '本轮')
    : undefined
  const evidence = original ? original.evidence : originalEvidence(review).map(evidenceOf)
  const lengths = [...new Set(evidence.map((item) => item.length).filter(Boolean))]
  const snapshot: WithdrawalSnapshot = {
    reviewKey,
    reviewId: Number(review.id),
    originalRoundId: `RV-${reviewKey}-O-1`,
    conclusion: String(review['审查结论'] ?? ''),
    evidence,
    lengths,
    differences: lengthDifferences(lengths),
    at: stamp(),
    corrected: false,
  }
  const ledger = readLedger()
  ledger.withdrawals.push(snapshot)
  pushOriginalRound(ledger, snapshot)
  writeLedger(ledger)
  return snapshot
}

export interface CorrectionResult {
  ok: boolean
  message: string
  roundIds: string[]
}

/**
 * 补正确认：原单只允许一次。把当前关联的新材料按轮次登记为受理记录；
 * 同一次提交可以登记两份（或多份）完整受理，等待审查人采用其中一份。
 */
export function confirmCorrection(review: EntryRow): CorrectionResult {
  const reviewKey = flowKey(review)
  const ledger = readLedger()
  let withdrawal = withdrawalFor(reviewKey)

  // 没有退回留档、也不是已撤回的审查，不登记补正确认。
  if (!withdrawal && String(review.status) !== '已撤回') {
    return { ok: true, message: '', roundIds: [] }
  }
  if (!withdrawal) withdrawal = ensureWithdrawal(review)
  if (withdrawal.corrected) {
    return {
      ok: false,
      message: '原单只提交一次补正确认，该确认已登记；如材料仍需核对，请从对应待办继续审查',
      roundIds: withdrawal.correctionRoundIds ?? [],
    }
  }

  const groups = currentEvidenceGroups(review, withdrawal.evidence)
  const roundIds: string[] = []
  for (const group of groups) {
    const round: AcceptedRound = {
      roundId: nextRoundId(reviewKey, group.token),
      reviewKey,
      reviewId: Number(review.id),
      sequence: roundsFor(reviewKey).length,
      kind: group.token === '本轮' ? 'correction' : 'remeasure',
      token: group.token,
      evidence: group.evidence,
      lengths: group.lengths,
      parcels: group.parcels,
      accepted: group.accepted,
      closed: false,
      adopted: false,
      mode: 'new-materials',
      at: stamp(),
    }
    ledger.rounds.push(round)
    roundIds.push(round.roundId)
  }
  withdrawal.corrected = true
  withdrawal.correctionRoundIds = roundIds
  writeLedger(ledger)
  return { ok: true, message: '', roundIds }
}

export interface AdoptResult {
  ok: boolean
  message: string
  round?: AcceptedRound
}

/**
 * 采用一份合格受理记录。较早的一轮只能用于旧边线的原方案回查；
 * 后一轮可以让测绘报告提交新版外业材料。审查办结后不再改换修订。
 */
export function adoptRound(review: EntryRow, roundId: string): AdoptResult {
  const reviewKey = flowKey(review)
  const ledger = readLedger()
  const withdrawal = withdrawalFor(reviewKey)
  if (!withdrawal) {
    return { ok: false, message: '该审查没有退回后的合格轮次可供采用' }
  }
  const closedPass = ledger.passes.find((pass) => pass.reviewKey === reviewKey)
  if (closedPass && closedPass.roundId !== roundId) {
    return {
      ok: false,
      message: `审查已按受理回执 ${closedPass.roundId} 办结，不能改换成另一个修订`,
    }
  }
  if (withdrawal.adoptedRoundId && withdrawal.adoptedRoundId !== roundId) {
    return {
      ok: false,
      message: `已正式采用受理回执 ${withdrawal.adoptedRoundId}，不能改换成另一个修订`,
    }
  }
  const candidates = candidateRounds(reviewKey)
  const round = candidates.find((item) => item.roundId === roundId)
  if (!round) {
    return { ok: false, message: `没有找到受理回执 ${roundId} 对应的审查轮次` }
  }
  if (!round.accepted) {
    return { ok: false, message: `受理回执 ${roundId} 的界址材料尚未完整受理，不能采用` }
  }
  // 采用后一轮时，本轮材料是同一提交里此前各合格轮次与这一轮的合并：
  // 报告最终采用的两侧实测都必须来自真正办结的这一轮。
  const sameSubmission = (withdrawal.correctionRoundIds ?? []).includes(roundId)
  const prefix = sameSubmission
    ? (withdrawal.correctionRoundIds ?? []).slice(
        0,
        (withdrawal.correctionRoundIds ?? []).indexOf(roundId) + 1,
      )
    : [roundId]
  const merged = prefix
    .map((id) => candidates.find((item) => item.roundId === id))
    .filter((item): item is AcceptedRound => !!item && item.accepted)
  if (merged.length > 1) {
    const evidence = new Map<number, EvidenceRef>()
    for (const item of merged) {
      for (const entry of item.evidence) evidence.set(entry.id, entry)
    }
    round.evidence = [...evidence.values()]
    round.lengths = [...new Set(round.evidence.map((item) => item.length).filter(Boolean))]
    round.parcels = [...new Set(round.evidence.map((item) => item.parcel).filter(Boolean))]
  }
  const firstSequence = Math.min(...candidates.map((item) => item.sequence))
  for (const item of ledger.rounds) {
    if (item.reviewKey !== reviewKey) continue
    item.adopted = item.roundId === roundId
    if (item.roundId === roundId) {
      item.mode = item.sequence === firstSequence && candidates.length > 1
        ? 'legacy-recheck'
        : 'new-materials'
    }
  }
  withdrawal.adoptedRoundId = roundId
  writeLedger(ledger)
  return { ok: true, message: `已采用受理回执 ${roundId}`, round }
}

export interface SubmitResult {
  ok: boolean
  message: string
  /** 通过说明只能使用实际受理并办结的一轮 */
  conclusion?: string
  receipt?: string
}

function summaryForRound(round: AcceptedRound): string {
  const lengthText = round.lengths.length ? `，边长 ${round.lengths.join('、')}m` : ''
  return `补正后合格（回执 ${round.roundId}）：核对界址 ${round.evidence.length} 条${lengthText}`
}

/**
 * 提交审查。退回后的原单必须补正过一次并采用一份完整受理记录才能办结；
 * 直接提交退回记录不会回到已确认，重复提交也不会新增第二笔通过。
 */
export function submitReview(review: EntryRow): SubmitResult {
  const reviewKey = flowKey(review)
  const ledger = readLedger()
  const withdrawal = withdrawalFor(reviewKey)

  // 已撤回但还没有补正留档：直接提交一律不通过。
  if (!withdrawal && String(review.status) === '已撤回') {
    return { ok: false, message: '该审查仍处于退回未补正状态，不能直接提交审查；请先对原单提交一次补正确认' }
  }

  if (withdrawal) {
    if (!withdrawal.corrected) {
      return { ok: false, message: '该审查仍处于退回未补正状态，不能直接提交审查；请先对原单提交一次补正确认' }
    }
    const candidates = candidateRounds(reviewKey)
    const adopted = candidates.find((round) => round.roundId === withdrawal.adoptedRoundId)
    if (!adopted) {
      const accepted = candidates.filter((round) => round.accepted)
      if (accepted.length === 0) {
        return { ok: false, message: '补正材料尚未取得完整受理，不能办结本轮审查' }
      }
      return {
        ok: false,
        message: `尚未选择采用的受理轮次（可用：${accepted.map((round) => round.roundId).join('、')}）`,
      }
    }
    if (!adopted.accepted) {
      return { ok: false, message: `采用的受理回执 ${adopted.roundId} 材料不完整，不能办结本轮审查` }
    }
    const existingPass = ledger.passes.find(
      (pass) => pass.reviewKey === reviewKey && pass.roundId === adopted.roundId,
    )
    if (existingPass) {
      return {
        ok: false,
        message: `本轮审查已按受理回执 ${adopted.roundId} 办结，重复提交不新增有效通过记录`,
        receipt: adopted.roundId,
      }
    }
    adopted.closed = true
    ledger.passes.push({
      reviewKey,
      roundId: adopted.roundId,
      reviewId: Number(review.id),
      at: stamp(),
    })
    writeLedger(ledger)
    return {
      ok: true,
      message: `已按受理回执 ${adopted.roundId} 办结本轮审查`,
      conclusion: summaryForRound(adopted),
      receipt: adopted.roundId,
    }
  }

  return submitLegacy(review)
}

/** 无退回历史的常规审查：每个原图幅只记一笔有效通过 */
function submitLegacy(review: EntryRow): SubmitResult {
  const reviewKey = flowKey(review)
  const ledger = readLedger()
  const legacyRoundId = `RV-${reviewKey}-P-1`
  if (ledger.passes.some((pass) => pass.reviewKey === reviewKey && pass.roundId === legacyRoundId)) {
    return {
      ok: false,
      message: '本轮审查已办结，重复提交不新增有效通过记录',
      receipt: legacyRoundId,
    }
  }
  const groups = currentEvidenceGroups(review)
  if (groups.some((group) => !group.accepted)) {
    return { ok: false, message: '关联界址材料尚未完整受理，不能办结本轮审查' }
  }
  const evidence = groups.flatMap((group) => group.evidence)
  ledger.rounds.push({
    roundId: legacyRoundId,
    reviewKey,
    reviewId: Number(review.id),
    sequence: roundsFor(reviewKey).length,
    kind: 'original',
    token: '本轮',
    evidence,
    lengths: [...new Set(groups.flatMap((group) => group.lengths))],
    parcels: [...new Set(groups.flatMap((group) => group.parcels))],
    accepted: true,
    closed: true,
    adopted: true,
    mode: 'new-materials',
    at: stamp(),
  })
  ledger.passes.push({ reviewKey, roundId: legacyRoundId, reviewId: Number(review.id), at: stamp() })
  writeLedger(ledger)
  return { ok: true, message: '', receipt: legacyRoundId }
}

/** 退回列表里的原轮留档（含边长差异），仅作核对，不具备通过资格 */
export function withdrawalOf(review: EntryRow): WithdrawalSnapshot | undefined {
  return withdrawalFor(flowKey(review))
}

/** 已被正式采用的一轮 */
export function adoptedRoundOf(review: EntryRow): AcceptedRound | undefined {
  const reviewKey = flowKey(review)
  const withdrawal = withdrawalFor(reviewKey)
  if (!withdrawal?.adoptedRoundId) return undefined
  return roundsFor(reviewKey).find((round) => round.roundId === withdrawal.adoptedRoundId)
}

/** 本轮通过说明可引用的、真正办结的一轮 */
export function closedRoundOf(review: EntryRow): AcceptedRound | undefined {
  const reviewKey = flowKey(review)
  const passes = readLedger().passes.filter((pass) => pass.reviewKey === reviewKey)
  const closed = roundsFor(reviewKey).filter((round) => round.closed)
  if (!closed.length) return undefined
  const lastPass = passes[passes.length - 1]
  return closed.find((round) => round.roundId === lastPass?.roundId) ?? closed[closed.length - 1]
}

/** 某一原单的全部受理轮次（含原退回留档） */
export function roundsOfReview(review: EntryRow): AcceptedRound[] {
  return roundsFor(flowKey(review))
}

/** 已受理但尚未办结的候选轮次 */
export function pendingRoundsOf(review: EntryRow): AcceptedRound[] {
  const reviewKey = flowKey(review)
  return candidateRounds(reviewKey).filter((round) => round.accepted && !round.closed)
}

export function passCountOf(review: EntryRow): number {
  const reviewKey = flowKey(review)
  return readLedger().passes.filter((pass) => pass.reviewKey === reviewKey).length
}

/** 已采用过的旧审查：按原图幅 + 关联回执核对，不重复登记 */
export function reviewByPlateReceipt(plate: string, receipt: string): EntryRow | undefined {
  return findReviewByPlateAndReceipt(plate, receipt)
}

/** 通过回执反查实际受理的那次办理 */
export function reviewByPassReceipt(receipt: string): EntryRow | undefined {
  const ledger = readLedger()
  const reviewKey = ledger.passes.find((item) => item.roundId === receipt)?.reviewKey
  if (!reviewKey) return undefined
  return listRows('review').find((row) => flowKey(row) === reviewKey)
}

/** 依原图幅与关联回执核对曾经采用的旧审查 */
export function findReviewByPlateAndReceipt(plate: string, receipt: string): EntryRow | undefined {
  const pass = readLedger().passes.find((item) => item.roundId === receipt)
  if (!pass) return undefined
  return listRows('review').find(
    (row) =>
      flowKey(row) === pass.reviewKey &&
      (!plate ||
        String(row['图幅编号'] ?? '') === plate ||
        String(row['登记编号'] ?? '') === plate),
  )
}

/* ------------------------------------------------------------------ */
/* 测绘报告：只能使用真正办结并正式采用的一轮                          */
/* ------------------------------------------------------------------ */

/** 报告与审查的关联：显式字段优先，其次同图幅/同登记/项目编号数字比对 */
export function reviewsForReport(report: EntryRow): EntryRow[] {
  const reviews = listRows('review')
  const explicit = ['审查编号', '审查回执', '依据回执', '图幅编号', '审查图幅']
    .map((field) => String(report[field] ?? '').trim())
    .filter(Boolean)
  if (explicit.length) {
    const matched = reviews.filter((review) =>
      explicit.some(
        (value) =>
          value === String(review['登记编号'] ?? '') ||
          value === String(review['图幅编号'] ?? '') ||
          String(review['图幅编号'] ?? '').includes(value),
      ),
    )
    if (matched.length) return matched
  }
  // 其次按报告里明确写出的审查登记编号/图幅编号做子串比对。
  const text = ['附注', '项目名称', '登记编号', '生效版本']
    .map((field) => String(report[field] ?? ''))
    .join(' ')
  const mentioned = reviews.filter(
    (review) =>
      (String(review['登记编号'] ?? '') && text.includes(String(review['登记编号']))) ||
      (String(review['图幅编号'] ?? '') && text.includes(String(review['图幅编号']))),
  )
  if (mentioned.length) return mentioned

  // 最后才按数字代号比对，且只认已经进入退回/办结台账的审查，避免误绑无关样例。
  const own = new Set([
    ...tokens(report['登记编号']),
    ...tokens(report['项目名称']),
    ...tokens(report['附注']),
  ])
  if (!own.size) return []
  const ledger = readLedger()
  return reviews.filter((review) => {
    const reviewKey = flowKey(review)
    const participates =
      !!withdrawalFor(reviewKey) ||
      ledger.passes.some((pass) => pass.reviewKey === reviewKey) ||
      String(review.status) === '已撤回'
    if (!participates) return false
    return [...tokens(review['图幅编号']), ...tokens(review['登记编号'])].some((token) =>
      own.has(token),
    )
  })
}

function reportKey(report: EntryRow): string {
  const reg = String(report['登记编号'] ?? '').trim()
  return reg || `REPO-${report.id}`
}

export interface ReportBasis {
  review: EntryRow
  round?: AcceptedRound
  /** 可用于新版外业材料报告 */
  usable: boolean
  /** 只能用于原方案回查 */
  legacyOnly?: boolean
  reason: string
}

/** 报告当前能采用的审查依据；退回结果不具通过资格 */
export function reportBasis(report: EntryRow): ReportBasis[] {
  return reviewsForReport(report).map((review) => {
    const reviewKey = flowKey(review)
    const withdrawal = withdrawalFor(reviewKey)

    if (!withdrawal) {
      if (String(review.status) === '已撤回') {
        return { review, usable: false, reason: '原退回结果没有通过资格' }
      }
      if (String(review.status) === '已确认') {
        const pass = readLedger().passes.find((item) => item.reviewKey === reviewKey)
        const closed = roundsFor(reviewKey).find(
          (round) => round.roundId === pass?.roundId && round.closed,
        )
        return { review, round: closed, usable: true, reason: '' }
      }
      return { review, usable: false, reason: '审查尚未办结，报告无法引用本轮实测' }
    }

    const adopted = roundsFor(reviewKey).find(
      (round) => round.roundId === withdrawal.adoptedRoundId,
    )
    if (!adopted) {
      return { review, usable: false, reason: '尚未正式采用合格受理轮次' }
    }
    if (!adopted.accepted) {
      return { review, usable: false, reason: '采用的受理轮次材料不完整' }
    }
    if (!adopted.closed || String(review.status) !== '已确认') {
      return { review, usable: false, reason: '采用的受理轮次尚未办结' }
    }
    if (adopted.mode === 'legacy-recheck') {
      return {
        review,
        round: adopted,
        usable: false,
        legacyOnly: true,
        reason: '旧边线原方案回查结果只能用于原方案核对，不能提交新版外业材料',
      }
    }
    return { review, round: adopted, usable: true, reason: '' }
  })
}

/**
 * 报告最终提交的校验。退回结果不能当成新的通过，正式采用的轮次
 * 也不能在提交报告时被改写成另一个修订。
 */
export function validateReportSubmission(report: EntryRow): { ok: boolean; message: string } {
  const basis = reportBasis(report)
  if (!basis.length) {
    // 显式写明了审查回执却找不到对应办理时，不能当作没有依据直接放行。
    const claimed = ['审查编号', '审查回执', '依据回执', '图幅编号', '审查图幅']
      .map((field) => String(report[field] ?? '').trim())
      .filter(Boolean)
    if (claimed.length) {
      return { ok: false, message: `报告写明的审查依据 ${claimed.join('、')} 无法核实为已办结的一轮` }
    }
    return { ok: true, message: '' }
  }
  const usable = basis.filter((item) => item.usable)
  if (usable.length === 0) {
    return {
      ok: false,
      message:
        basis.map((item) => item.reason).filter(Boolean).join('；') ||
        '审查依据不足，不能提交报告',
    }
  }
  // 已冻结过依据的报告，采用轮次必须仍是当时那一轮，不能被换成另一个修订。
  const frozen = reportBasisRecord(report)
  if (frozen) {
    const adopted = adoptedRoundOf(usable[0].review)
    if (!adopted) {
      // 退回结果不能替换已冻结的通过依据
      return { ok: false, message: `报告已采用受理回执 ${frozen.roundId}，不能改用退回结果` }
    }
    if (adopted.roundId !== frozen.roundId) {
      return { ok: false, message: `报告已采用受理回执 ${frozen.roundId}，不能改换成另一个修订` }
    }
  }
  return { ok: true, message: '' }
}

/** 报告已冻结的采用依据 */
export function reportBasisRecord(report: EntryRow): ReportBasisRecord | undefined {
  return readLedger().reportBases.find(
    (item) => item.reportId === Number(report.id) || item.reportKey === reportKey(report),
  )
}

/** 报告最终提交成功后冻结采用的依据 */
export function captureReportSubmission(report: EntryRow): ReportBasis | undefined {
  const basis = reportBasis(report).find((item) => item.usable)
  if (!basis?.round) return undefined
  const ledger = readLedger()
  const existing = reportBasisRecord(report)
  if (existing) return basis
  ledger.reportBases.push({
    reportId: Number(report.id),
    reportKey: reportKey(report),
    reviewKey: flowKey(basis.review),
    roundId: basis.round.roundId,
    mode: basis.round.mode,
    at: stamp(),
  })
  writeLedger(ledger)
  return basis
}

/** 报告引用的一轮实测，供报告页核对两侧读数 */
export function reportRound(report: EntryRow): AcceptedRound | undefined {
  const frozen = reportBasisRecord(report)
  if (frozen) {
    const round = readLedger().rounds.find((item) => item.roundId === frozen.roundId)
    if (round) return round
  }
  return reportBasis(report).find((item) => item.usable)?.round
}

/** 对应的待办：仍需继续审查的记录 */
export function pendingReviewForReport(report: EntryRow): EntryRow | undefined {
  return reportBasis(report).find((item) => !item.usable)?.review
}

// 本模块被动态加载后登记自身，领域模块的同步查询才能看到台账。
installReviewWorkflow({
  captureWithdrawal,
  confirmCorrection,
  adoptRound,
  submitReview,
  withdrawalOf,
  adoptedRoundOf,
  closedRoundOf,
  pendingRoundsOf,
  passCountOf,
  reviewByPassReceipt,
  findReviewByPlateAndReceipt,
  reviewBoundaries,
  reviewsForReport,
  reportBasis,
  validateReportSubmission,
  captureReportSubmission,
  reportRound,
  reportBasisRecord,
  pendingReviewForReport,
  roundsOfReview,
} as unknown as typeof import('./review-workflow'))
