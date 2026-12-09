<template>
  <section class="obs-panel" data-testid="observation-review-panel">
    <header class="obs-head">
      <h3>{{ mode === 'browsersession' ? '浏览器观测看板' : '预加载项待复核清单' }}</h3>
      <p class="obs-hint">
        <template v-if="mode === 'browsersession'">
          阶段区分正在预热、可开始正式测量与已完成回访；暖缓存只认本会话回访字节小于预热首笔字节的证据，并发标签页不得互办。
        </template>
        <template v-else>
          观测阶段会反映到每条预加载项；关联会话取得本会话回访完成的暖缓存证据后，确认预载才会放行。
        </template>
      </p>
    </header>

    <!-- 浏览器观测看板 -->
    <div v-if="mode === 'browsersession'" class="table-scroll">
      <table class="data-table obs-table">
        <thead>
          <tr>
            <th>测量申请</th>
            <th>标签页</th>
            <th>观测阶段</th>
            <th>图册资源</th>
            <th>预热首笔</th>
            <th>回访字节</th>
            <th>缓存开关</th>
            <th>暖缓存证据</th>
            <th>复核裁决 / 并发提示</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in board" :key="String(item.row.id)" :data-status="item.phase" :data-testid="`obs-row-${item.row.id}`">
            <td>{{ item.application }}</td>
            <td>{{ item.tab }}</td>
            <td><span class="phase-badge" :data-phase="item.phase">{{ item.phase }}</span></td>
            <td class="path-cell">{{ item.resourcePath }}</td>
            <td>{{ item.warmBytes === null ? '-' : `${item.warmBytes} B` }}</td>
            <td>{{ item.revisitBytes === null ? '-' : `${item.revisitBytes} B` }}</td>
            <td>{{ item.cacheSwitch || '-' }}</td>
            <td>
              <span class="evidence" :data-ok="String(item.hasEvidence)">
                {{ item.hasEvidence ? '证据成立' : '无证据' }}
              </span>
            </td>
            <td class="verdict-cell">
              <p v-if="item.blocker" class="blocker">{{ item.blocker }}</p>
              <p v-else-if="item.concurrent" class="warn">同一申请存在并发活跃会话，暖缓存按会话分别认定</p>
              <p v-else class="ok-dim">可按阶段继续推进</p>
              <div class="obs-actions">
                <button
                  v-for="action in availableActions(item)"
                  :key="action"
                  class="link"
                  type="button"
                  :data-testid="`obs-action-${item.row.id}-${action}`"
                  @click="emit('action', action, item.row)"
                >
                  {{ action }}
                </button>
              </div>
            </td>
          </tr>
          <tr v-if="!board.length">
            <td colspan="9" class="empty-state">暂无浏览器观测会话</td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 预加载项待复核清单 -->
    <div v-else class="table-scroll">
      <table class="data-table obs-table">
        <thead>
          <tr>
            <th>预载登记编号</th>
            <th>目标路径</th>
            <th>当前状态</th>
            <th>关联观测会话</th>
            <th>阶段进度</th>
            <th>暖缓存证据</th>
            <th>复核结论</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in queue" :key="String(item.prefetch.id)" :data-testid="`review-row-${item.prefetch.id}`">
            <td>{{ item.prefetch['登记编号'] }}</td>
            <td class="path-cell">{{ item.prefetch['目标路径'] }}</td>
            <td>{{ item.prefetch.status }}</td>
            <td>{{ item.sessions.length ? item.sessions.map((s) => `${s.application}·${s.tab}`).join('；') : '未挂接' }}</td>
            <td>
              <span v-for="s in item.sessions" :key="String(s.row.id)" class="phase-badge" :data-phase="s.phase">{{ s.phase }}</span>
              <span v-if="!item.sessions.length" class="ok-dim">—</span>
            </td>
            <td>
              <span class="evidence" :data-ok="String(item.evidenceReady)">
                {{ item.evidenceReady ? '证据成立' : '未成立' }}
              </span>
            </td>
            <td class="verdict-cell">
              <p :class="item.evidenceReady ? 'ok-dim' : item.blocked ? 'blocker' : 'warn'">{{ item.reason }}</p>
            </td>
            <td>
              <div class="obs-actions">
                <button
                  v-for="s in item.sessions.filter((s) => s.reviewable)"
                  :key="String(s.row.id)"
                  class="link"
                  type="button"
                  :data-testid="`goto-revisit-${s.row.id}`"
                  @click="emit('action', '复核通过', s.row)"
                >
                  复核 {{ s.application }}·{{ s.tab }}
                </button>
                <button
                  v-for="s in item.sessions.filter((s) => s.phase === '待重新预热')"
                  :key="`restart-${s.row.id}`"
                  class="link"
                  type="button"
                  :data-testid="`goto-restart-${s.row.id}`"
                  @click="emit('action', '确认重新预热', s.row)"
                >
                  重新预热 {{ s.application }}·{{ s.tab }}
                </button>
                <span v-if="!hasSessionAction(item)" class="ok-dim">等待观测推进</span>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<script setup lang="ts">
import type { EntryRow } from '@/data/types'
import type { ObservationBoardItem, PrefetchReviewItem } from '@/api/local-service'

const props = defineProps<{
  mode: 'browsersession' | 'prefetch'
  board: ObservationBoardItem[]
  queue: PrefetchReviewItem[]
}>()

const emit = defineEmits<{
  (e: 'action', action: string, row: EntryRow): void
}>()

/** 只在看板上给出当前阶段真正能推进的动作，避免复查人越级操作。 */
function availableActions(item: ObservationBoardItem): string[] {
  const phase = item.phase
  const allowed: Record<string, string[]> = {
    待受理: ['受理测量'],
    已受理: ['开始预热'],
    预热中: ['预热完成', '标记重新预热'],
    可正式测量: ['发起回访', '标记重新预热'],
    回访待复核: item.blocker ? ['标记重新预热'] : ['复核通过', '标记重新预热'],
    待重新预热: ['确认重新预热'],
    回访完成: [],
    已撤回: [],
  }
  return allowed[phase] ?? []
}

function hasSessionAction(item: PrefetchReviewItem): boolean {
  return item.sessions.some((s) => s.reviewable || s.phase === '待重新预热')
}
</script>

<style scoped>
.obs-panel {
  background: #f8fafc;
  border: 1px solid #cfdbd5;
  border-radius: 10px;
  padding: 16px;
  margin-bottom: 16px;
}
.obs-head h3 {
  margin: 0 0 6px;
  font-size: 15px;
  color: #173c32;
}
.obs-hint {
  margin: 0 0 12px;
  font-size: 12px;
  color: #50665e;
}
.obs-table {
  font-size: 12px;
}
.path-cell {
  font-family: 'IBM Plex Mono', monospace;
  word-break: break-all;
}
.phase-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  white-space: nowrap;
  background: #e6ede7;
  color: #344e40;
}
.phase-badge[data-phase='预热中'] { background: #dbeafe; color: #1d4ed8; }
.phase-badge[data-phase='可正式测量'] { background: #fef3c7; color: #b45309; }
.phase-badge[data-phase='回访待复核'] { background: #ffedd5; color: #c2410c; }
.phase-badge[data-phase='回访完成'] { background: #dcfce7; color: #15803d; }
.phase-badge[data-phase='待重新预热'] { background: #fee2e2; color: #b91c1c; }
.evidence {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
}
.evidence[data-ok='true'] { background: #dcfce7; color: #15803d; }
.evidence[data-ok='false'] { background: #f1f5f9; color: #64748b; }
.verdict-cell p { margin: 0 0 6px; }
.blocker { color: #b91c1c; font-size: 12px; }
.warn { color: #b45309; font-size: 12px; }
.ok-dim { color: #50665e; font-size: 12px; }
.obs-actions { display: flex; flex-wrap: wrap; gap: 10px; }
</style>
