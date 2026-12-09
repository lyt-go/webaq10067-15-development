import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, resetRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { domainFor } from '@/domain'

const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) throw new Error(`没有登记名为 ${key} 的业务模块`)
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (!pairs.length) return rows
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
  const domain = domainFor(key)
  const missing = domain.validate(values)
  if (missing.length) {
    return { ok: false, message: `校验失败：${missing.join('、')}` }
  }
  const crossIssues = domain.validateCrossModule ? domain.validateCrossModule(values) : []
  if (crossIssues.length) {
    const warnings = crossIssues.join('; ')
    if (!warnings.includes('未找到')) {
      return { ok: false, message: `跨模块校验警告：${warnings}` }
    }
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
  const extraMsg = crossIssues.length ? ` (跨模块提示：${crossIssues.join(', ')})` : ''
  return { ok: true, message: `${meta.entity}已登记${extraMsg}` }
}

export function runAction(key: string, id: number, action: string): ActionResult {
  const meta = moduleMeta(key)
  const domain = domainFor(key)
  const target = domain.actionTarget(action)
  if (!target) return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    const sourceField = hold.source_match_field ?? hold.match_field
    // 仅当来源模块里确实挂接了关联流程时才启用门禁；未挂接的历史条目沿用原通用流转。
    const linked = link ? listRows(hold.source).some((sourceRow) => sourceRow[sourceField] === link) : false
    if (linked) {
      const satisfied = listRows(hold.source).some(
        (sourceRow) => sourceRow[sourceField] === link && sourceRow.status === hold.source_status,
      )
      if (!satisfied) {
        return { ok: false, message: hold.message }
      }
    }
  }
  // 领域级动作门禁（如浏览器观测的会话隔离与回访证据裁决）。
  const guard = (domain as { guardAction?: (action: string, row: EntryRow) => string | null }).guardAction
  if (guard) {
    const blocked = guard(action, rows[index])
    if (blocked) return { ok: false, message: blocked }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  // 浏览器观测：阶段状态落盘到观测阶段字段，并处理并发会话与回访证据。
  let finalStatus = target
  if (key === 'browsersession') {
    finalStatus = applyBrowserSessionRules(action, updated)
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)

  // 跨模块联动: 确认剖面后同步更新基线
  if (key === 'profile' && action === '确认剖面') {
    syncBaselineOnProfileConfirm(updated)
  }
  if (key === 'bundle' && action === '确认捆包') {
    syncChunksOnBundleConfirm(updated)
  }

  return { ok: true, message: `${meta.entity}已${action}，当前阶段「${finalStatus}」` }
}

const BROWSER_TERMINAL_STATUSES = ['回访完成', '已撤回']

/**
 * 浏览器观测落盘规则：
 * - 观测阶段字段与状态机保持同步，列表里直接能看到当前所处阶段；
 * - 开始预热撞上同申请的另一活跃会话时，本会话落到「待重新预热」；
 * - 回访待复核且暂无本会话暖证据时挂异常，提示复查人不能凭三段渲染认定；
 * - 复核通过（门禁已保证证据成立）后清除异常并结束。
 */
function applyBrowserSessionRules(action: string, row: EntryRow): string {
  const session = domainFor('browsersession') as typeof import('@/domain/browsersession')
  const status = session.ACTION_RULES[action] ?? String(row.status)

  let finalStatus = status
  if (action === '开始预热' && session.hasConcurrentActiveSession(
    session.applicationKey(row['测量申请编号']), Number(row.id),
  )) {
    finalStatus = '待重新预热'
  }

  row.status = finalStatus
  row['观测阶段'] = finalStatus
  row.pending = !BROWSER_TERMINAL_STATUSES.includes(finalStatus)

  if (finalStatus === '回访待复核') {
    row.abnormal = session.reviewBlocker(row) !== null
  } else if (finalStatus === '回访完成') {
    row.abnormal = false
  }
  return finalStatus
}

function syncBaselineOnProfileConfirm(profile: EntryRow): void {
  const version = String(profile['生效版本'] || '').trim()
  if (!version) return
  const baselines = listRows('baseline')
  const hasBaseline = baselines.some(row => String(row['基线版本'] || '') === version)
  if (!hasBaseline) {
    const newId = Math.max(0, ...baselines.map(r => Number(r.id) || 0)) + 1
    const baselineEntry: EntryRow = {
      id: newId,
      基线版本: version,
      测量指标: 'profile_confirm_auto',
      基线数值: '0',
      登记编号: `BASE-${String(newId).padStart(4, '0')}`,
      负责人: String(profile['负责人'] || 'system'),
      生效版本: version,
      附注: `由${profile['剖面名称']}确认时自动生成`,
      status: '草稿',
      pending: true,
      abnormal: false,
    }
    saveRows('baseline', [...baselines, baselineEntry])
  }
}

function syncChunksOnBundleConfirm(bundle: EntryRow): void {
  const bundleName = String(bundle['捆包名称'] || '').trim()
  if (!bundleName) return
  const chunks = listRows('chunk')
  const affectedChunks = chunks.filter(row => String(row['所属捆包'] || '').includes(bundleName))
  if (!affectedChunks.length) return
  const updatedChunks = chunks.map(row => {
    if (String(row['所属捆包'] || '').includes(bundleName) && row.status === '草稿') {
      return { ...row, status: '待确认', pending: true }
    }
    return row
  })
  saveRows('chunk', updatedChunks)
}

export function batchCreate(key: string, entries: Record<string, string>[]): { results: ActionResult[]; successCount: number } {
  const results: ActionResult[] = []
  let successCount = 0
  for (const entry of entries) {
    const result = createEntry(key, entry)
    results.push(result)
    if (result.ok) successCount++
  }
  return { results, successCount }
}

export function batchAction(key: string, action: string): { results: ActionResult[]; successCount: number } {
  const rows = listRows(key)
  const results: ActionResult[] = []
  let successCount = 0
  for (const row of rows) {
    if (row.status === '草稿') {
      const result = runAction(key, Number(row.id), action)
      results.push(result)
      if (result.ok) successCount++
    }
  }
  return { results, successCount }
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(key: string, filters: Record<string, string> = {}): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => String(row[field] ?? '')), row.status].map(csvCell).join(','))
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

export function exportAllModules(): { filename: string; content: string } {
  const allModuleRows = allRows()
  const lines: string[] = ['module,id,status,']
  for (const [key, rows] of Object.entries(allModuleRows)) {
    const meta = moduleMeta(key)
    if (!lines.length) lines.push(`module,id,${meta.fields.join(',')},status`)
    for (const row of rows) {
      lines.push([key, row.id, ...meta.fields.map(f => String(row[f] ?? '')), row.status].map(csvCell).join(','))
    }
  }
  return { filename: 'all-modules-export.csv', content: `\uFEFF${lines.join('\n')}` }
}

export function exportJSON(key: string, filters: Record<string, string> = {}): string {
  const rows = filterRows(listRows(key), filters)
  return JSON.stringify({ module: key, exportedAt: new Date().toISOString(), count: rows.length, rows }, null, 2)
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

export function crossModuleAnalysis(): { key: string; name: string; crossCheckCount: number }[] {
  const modules = [...MODULE_BY_KEY.values()]
  return modules.map(meta => {
    const rows = listRows(meta.key)
    let crossCheckCount = 0
    const domain = domainFor(meta.key)
    if (domain.validateCrossModule) {
      for (const row of rows) {
        const values: Record<string, string> = {}
        for (const field of meta.fields) {
          values[field] = String(row[field] ?? '')
        }
        const issues = domain.validateCrossModule(values)
        crossCheckCount += issues.length
      }
    }
    return { key: meta.key, name: meta.name, crossCheckCount }
  })
}

export function detectAnomalies(key: string): { rowId: number; message: string }[] {
  const domain = domainFor(key)
  if (domain.detectAnomalies) {
    return domain.detectAnomalies(listRows(key))
  }
  return []
}

export function getAggregations(key: string): Record<string, unknown> | null {
  const domain = domainFor(key)
  if (domain.aggregations) {
    return domain.aggregations(listRows(key))
  }
  return null
}

export type ObservationBoardItem = {
  row: EntryRow
  application: string
  tab: string
  phase: string
  resourcePath: string
  warmBytes: number | null
  revisitBytes: number | null
  cacheSwitch: string
  hasEvidence: boolean
  blocker: string | null
  concurrent: boolean
  reviewable: boolean
}

/**
 * 浏览器观测看板：按测量申请归并各标签页会话，标明阶段、暖缓存证据与并发情况。
 * 复查人据此判断每个会话是可继续、待复核还是需要确认后重新预热。
 */
export function loadObservationBoard(): ObservationBoardItem[] {
  const session = domainFor('browsersession') as typeof import('@/domain/browsersession')
  return listRows('browsersession').map((row) => {
    const application = session.applicationKey(row['测量申请编号'])
    const blocker = session.reviewBlocker(row)
    return {
      row,
      application,
      tab: String(row['会话标签页'] ?? ''),
      phase: String(row.status),
      resourcePath: String(row['图册资源路径'] ?? ''),
      warmBytes: toByteNumber(row['预热首笔字节']),
      revisitBytes: toByteNumber(row['回访字节']),
      cacheSwitch: String(row['缓存开关'] ?? ''),
      hasEvidence: session.hasWarmCacheEvidence(row),
      blocker,
      concurrent: session.hasConcurrentActiveSession(application, Number(row.id)),
      reviewable: String(row.status) === '回访待复核',
    }
  })
}

export type PrefetchReviewItem = {
  prefetch: EntryRow
  sessions: ObservationBoardItem[]
  evidenceReady: boolean
  pendingReview: number
  blocked: number
  reason: string
}

/**
 * 预加载项待复核清单：把观测阶段状态反映到每个预加载项上。
 * 只有关联会话取得本会话回访完成的暖缓存证据，确认预载才会放行。
 */
export function loadPrefetchReviewQueue(): PrefetchReviewItem[] {
  const board = loadObservationBoard()
  return listRows('prefetch').map((prefetch) => {
    const ref = String(prefetch['登记编号'] ?? '')
    const sessions = board.filter((item) => String(item.row['关联预载项'] ?? '') === ref)
    if (!sessions.length) {
      return { prefetch, sessions, evidenceReady: false, pendingReview: 0, blocked: 0, reason: '未挂接浏览器观测' }
    }
    const evidenceReady = sessions.some((item) => item.phase === '回访完成' && item.hasEvidence)
    const pendingReview = sessions.filter((item) => item.reviewable).length
    // 只要存在未取得本会话暖证据的关联会话（含被复核拦下、待重新预热、仍在预热），就计入阻塞。
    const blocked = sessions.filter((item) => !(item.phase === '回访完成' && item.hasEvidence)).length
    let reason: string
    if (evidenceReady) {
      reason = '已取得本会话回访完成的暖缓存证据，可确认预载'
    } else if (sessions.some((item) => item.blocker !== null)) {
      reason = '回访缺少本会话字节证据，不能凭三段渲染认定暖缓存'
    } else if (pendingReview > 0) {
      reason = '回访已发起，等待复查人复核'
    } else if (sessions.some((item) => item.phase === '待重新预热')) {
      reason = '会话因并发访问需确认后重新预热，尚未取得本会话暖缓存'
    } else {
      reason = '观测会话仍在预热或可测量阶段，尚未完成真实回访'
    }
    return { prefetch, sessions, evidenceReady, pendingReview, blocked, reason }
  })
}

function toByteNumber(value: unknown): number | null {
  if (value === undefined || value === null || String(value).trim() === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}