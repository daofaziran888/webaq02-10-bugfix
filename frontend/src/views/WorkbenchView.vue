<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <details
      v-if="meta.key === 'review' && hasReviewFlowRecords"
      class="cross-module-panel workflow-section"
      data-testid="review-workflow"
      :open="showReviewFlow"
    >
      <summary class="cross-module-toggle" @click.prevent="toggleReviewFlow">
        退回与补正留档（{{ rows.length }} 条审查记录）
        <span class="toggle-indicator">{{ showReviewFlow ? '收起材料' : '展开材料' }}</span>
      </summary>
      <div v-if="showReviewFlow" class="cross-module-body">
        <ReviewFlowPanel v-if="reviewFlowDetails.length" :details="reviewFlowDetails" @changed="reloadAfterAdopt" />
        <p v-else class="empty-state">正在读取受理台账…</p>
      </div>
    </details>

    <details
      v-if="meta.key === 'report' && hasReportBasisRecords"
      class="cross-module-panel workflow-section"
      data-testid="report-workflow"
      :open="showReportFlow"
    >
      <summary class="cross-module-toggle" @click.prevent="toggleReportFlow">
        报告采用的审查依据（{{ rows.length }} 份报告）
        <span class="toggle-indicator">{{ showReportFlow ? '收起材料' : '展开材料' }}</span>
      </summary>
      <div v-if="showReportFlow" class="cross-module-body">
        <ReportBasisPanel v-if="reportFlowDetails.length" :details="reportFlowDetails" />
        <p v-else class="empty-state">正在读取审查依据…</p>
      </div>
    </details>

    <details class="cross-module-panel" data-testid="cross-module-panel" :open="showCrossModule">
      <summary class="cross-module-toggle" @click.prevent="toggleCrossModule">
        跨模块数据流分析（{{ relevantFlows.length }} 组关联）
        <span class="toggle-indicator">{{ showCrossModule ? '收起' : '展开' }}</span>
      </summary>
      <div v-if="showCrossModule" class="cross-module-body">
        <div v-if="relevantFlows.length === 0" class="empty-state">
          当前模块暂无跨模块数据流关联
        </div>
        <div v-for="flow in relevantFlows" :key="flow.id" class="flow-card">
          <div class="flow-card-header">
            <h4>{{ flow.name }}</h4>
            <span class="flow-badge" :class="flow.statusClass">{{ flow.outputCount }} 条输出</span>
          </div>
          <p class="flow-desc">{{ flow.description }}</p>
          <ul class="flow-output-list">
            <li
              v-for="(output, oi) in flow.outputs.slice(0, 5)"
              :key="oi"
              class="flow-output-item"
              :class="`status-${output.status}`"
            >
              <span class="output-dot"></span>
              <span class="output-summary">{{ output.summary }}</span>
              <span class="output-meta">({{ output.sourceModule }}#{{ output.sourceId }} → {{ output.targetModule }}#{{ output.targetId }})</span>
            </li>
          </ul>
          <p v-if="flow.outputs.length > 5" class="flow-more">… 还有 {{ flow.outputs.length - 5 }} 条输出</p>
        </div>
        <button class="btn ghost" data-testid="refresh-cross-module" @click="refreshCrossModule">
          刷新跨模块分析
        </button>
      </div>
    </details>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref } from 'vue'

import {
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  runAction as applyAction,
} from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import type { CrossModuleFlow } from '@/domain/cross-module'
import type { ReportBasisDetail, ReviewDetail } from './reviewDetail'

const ReviewFlowPanel = defineAsyncComponent(() => import('./ReviewFlowPanel.vue'))
const ReportBasisPanel = defineAsyncComponent(() => import('./ReportBasisPanel.vue'))

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})
const showCrossModule = ref(false)

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

// ----- 跨模块数据流面板 -----
const allFlows = ref<CrossModuleFlow[]>([])
const crossModuleLoading = ref(false)

async function refreshCrossModule() {
  if (crossModuleLoading.value) return
  crossModuleLoading.value = true
  try {
    // 分析面板按需加载：未展开「材料」前不把跨模块计算与各模块领域逻辑打进首屏脚本。
    const { executeAllFlows } = await import('@/domain/cross-module')
    allFlows.value = executeAllFlows()
  } finally {
    crossModuleLoading.value = false
  }
}

// ----- 审查 / 报告流转核对面板 -----
const reviewFlowDetails = ref<ReviewDetail[]>([])
const reportFlowDetails = ref<ReportBasisDetail[]>([])

// 流转核对面板：只有进入内业审查/测绘报告且相关记录确实存在时才按需加载，
// 首屏脚本不携带台账实现，也不展开任何材料明细。
const hasReviewFlowRecords = computed(() =>
  meta.key === 'review' &&
  rows.value.some(
    (row) =>
      ['已撤回', '待确认'].includes(String(row.status)) ||
      row.abnormal ||
      !!row['最终回执'],
  ),
)
const hasReportBasisRecords = computed(() => meta.key === 'report' && rows.value.length > 0)
const showReviewFlow = ref(false)
const showReportFlow = ref(false)

async function refreshWorkflowDetails() {
  if (meta.key === 'review' && hasReviewFlowRecords.value && showReviewFlow.value) {
    const { loadReviewWorkflow } = await import('@/domain/review-registry')
    await loadReviewWorkflow()
    const { reviewDetails } = await import('./reviewDetail')
    reviewFlowDetails.value = reviewDetails(rows.value)
  } else if (meta.key === 'report' && hasReportBasisRecords.value && showReportFlow.value) {
    const { loadReviewWorkflow } = await import('@/domain/review-registry')
    await loadReviewWorkflow()
    const { reportDetails } = await import('./reviewDetail')
    reportFlowDetails.value = reportDetails(rows.value)
  }
}

function toggleReviewFlow() {
  showReviewFlow.value = !showReviewFlow.value
  if (showReviewFlow.value && !reviewFlowDetails.value.length) {
    void refreshWorkflowDetails()
  }
}

function toggleReportFlow() {
  showReportFlow.value = !showReportFlow.value
  if (showReportFlow.value && !reportFlowDetails.value.length) {
    void refreshWorkflowDetails()
  }
}

const relevantFlows = computed(() => {
  return allFlows.value
    .filter(flow => flow.consumer === meta.key || flow.writer === meta.key)
    .map(flow => ({
      ...flow,
      outputCount: flow.outputs.length,
      statusClass:
        flow.outputs.every(o => o.status === 'linked') ? 'all-linked'
        : flow.outputs.some(o => o.status === 'linked') ? 'partial-linked'
        : 'none-linked',
    }))
})

function toggleCrossModule() {
  showCrossModule.value = !showCrossModule.value
  if (showCrossModule.value && allFlows.value.length === 0) {
    void refreshCrossModule()
  }
}
// ---------------------------

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function reloadAfterAdopt() {
  await reload()
  await refreshWorkflowDetails()
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    await refreshWorkflowDetails()
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

onMounted(reload)
</script>
