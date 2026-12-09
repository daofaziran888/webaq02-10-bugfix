<template>
  <div class="review-flow-panel" data-testid="report-basis-panel">
    <article v-for="item in items" :key="String(item.report.id)" class="flow-card">
      <div class="flow-card-header">
        <h4>{{ item.report['项目名称'] }}</h4>
        <span class="flow-badge">{{ item.report.status }}</span>
      </div>
      <ul class="flow-output-list">
        <li v-for="basis in item.basis" :key="String(basis.review.id)" class="flow-output-item">
          <span class="output-summary">
            审查 {{ basis.review['图幅编号'] }}：
            <template v-if="basis.round">
              采用回执 {{ basis.round.roundId }}，实测
              {{ basis.round.evidence.map((e) => `${e.parcel || e.point} ${e.length}m`).join('、') }}
            </template>
            <template v-else>尚未形成可采用的实测依据</template>
            —— {{ basis.usable ? '可用于新版外业材料' : basis.reason }}
          </span>
        </li>
        <li v-if="item.frozen" class="flow-output-item">
          <span class="output-summary">
            报告已冻结依据：回执 {{ item.frozen.roundId }}（{{ item.frozen.mode === 'legacy-recheck' ? '原方案回查' : '新版外业材料' }}）
          </span>
        </li>
      </ul>
    </article>
    <p v-if="!items.length" class="empty-state">当前报告没有可核对的审查依据</p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

import type { ReportBasisDetail } from './reviewDetail'

const props = defineProps<{ details: ReportBasisDetail[] }>()
const items = computed(() => props.details)
</script>
