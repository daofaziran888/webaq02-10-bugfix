<template>
  <div class="review-flow-panel" data-testid="review-flow-panel">
    <article v-for="item in items" :key="String(item.row.id)" class="flow-card">
      <div class="flow-card-header">
        <h4>{{ item.row['图幅编号'] }}</h4>
        <span class="flow-badge">{{ item.row.status }}</span>
      </div>
      <p class="flow-desc">当前结论：{{ item.row['审查结论'] }}</p>

      <ul class="flow-output-list">
        <li class="flow-output-item">
          <span class="output-summary">
            <template v-if="item.withdrawal">
              原轮留档：{{ item.withdrawal.conclusion }}
              <template v-if="item.withdrawal.differences.length">
                （发现边长差异
                {{ item.withdrawal.differences.map((d) => `${d.from}m ↔ ${d.to}m，差 ${d.diff}m`).join('；') }}）
              </template>
            </template>
            <template v-else>原轮留档：尚无退回记录</template>
          </span>
        </li>
        <li v-if="item.withdrawal" class="flow-output-item">
          <span class="output-summary">
            补正确认：{{ item.withdrawal.corrected ? '已登记（原单仅此一次）' : '尚未提交' }}
          </span>
        </li>
        <li v-for="round in item.rounds" :key="round.roundId" class="flow-output-item">
          <span class="output-summary">
            受理回执 {{ round.roundId }}（{{ round.kind === 'original' ? '原退回' : round.mode === 'legacy-recheck' ? '旧边线原方案回查' : '新版外业材料' }}）
            ：{{ round.lengths.join('、') }}m，
            {{ round.accepted ? '完整受理' : '材料不完整' }}，
            {{ round.closed ? '已办结' : '待办结' }}
            <template v-if="round.adopted">，正式采用</template>
          </span>
          <button
            v-if="round.accepted && !round.closed && !round.adopted"
            class="link"
            type="button"
            :data-testid="`adopt-${round.roundId}`"
            @click="adopt(item.row, round.roundId)"
          >
            采用此轮
          </button>
        </li>
        <li v-if="item.pending.length" class="flow-output-item">
          <span class="output-summary">
            待办：{{ item.pending.map((round) => round.roundId).join('、') }} 尚未选择采用
          </span>
        </li>
      </ul>
    </article>
    <p v-if="errorMessage" class="error-text">{{ errorMessage }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'

import { adoptReviewReceipt } from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import type { ReviewDetail } from './reviewDetail'

const props = defineProps<{ details: ReviewDetail[] }>()
const emit = defineEmits<{ (event: 'changed'): void }>()

const items = computed(() => props.details)
const errorMessage = ref('')

async function adopt(row: EntryRow, roundId: string) {
  errorMessage.value = ''
  const result = await adoptReviewReceipt('review', Number(row.id), roundId)
  if (!result.ok) {
    errorMessage.value = result.message
    return
  }
  emit('changed')
}
</script>
