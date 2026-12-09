/* 浏览器观测状态机与预加载项联动的端到端验证（通过 local-service 真实落盘路径）。 */
import './register-globals'

const [{ runAction, loadObservationBoard, loadPrefetchReviewQueue, listEntries }, { saveRows, listRows }] = await Promise.all([
  import('../frontend/src/api/local-service'),
  import('../frontend/src/data/local-store'),
])
import type { EntryRow } from '../frontend/src/data/types'

let passed = 0
let failed = 0
function check(name: string, cond: boolean, detail = '') {
  if (cond) { passed += 1; console.log(`  ✓ ${name}`) }
  else { failed += 1; console.error(`  ✗ ${name} ${detail}`) }
}

function makeSession(application: string, tab: string, extra: Record<string, string | number> = {}): number {
  const rows = listRows('browsersession')
  const id = Math.max(0, ...rows.map((r) => Number(r.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    status: '待受理',
    pending: true,
    abnormal: false,
    测量申请编号: application,
    会话标签页: tab,
    观测阶段: '待受理',
    关联预载项: '',
    图册资源路径: '/atlas/chunks/trail-profile.js',
    预热首笔字节: '',
    回访字节: '',
    缓存开关: '允许缓存',
    渲染分段: '',
    登记编号: `BSES-${String(9000 + id).padStart(4, '0')}`,
    负责人: 'tester',
    生效版本: '1.3.1',
    附注: '',
    ...extra,
  }
  saveRows('browsersession', [...rows, entry])
  return id
}

function statusOf(id: number): string {
  return listRows('browsersession').find((r) => Number(r.id) === id)!.status as string
}

console.log('\n场景1：完整暖化流程（预热→可测量→回访→复核通过），579B→300B')
{
  const a = makeSession('T-APP-1', '标签页A')
  check('新建会话为待受理', statusOf(a) === '待受理')
  check('待受理直接开始预热被拦', !runAction('browsersession', a, '开始预热').ok)
  check('受理测量成功', runAction('browsersession', a, '受理测量').ok)
  check('受理后为已受理（重开申请可继续）', statusOf(a) === '已受理')
  check('开始预热成功', runAction('browsersession', a, '开始预热').ok)
  check('阶段为预热中', statusOf(a) === '预热中')
  const warming = listRows('browsersession').find((r) => Number(r.id) === a)!
  saveRows('browsersession', listRows('browsersession').map((r) => Number(r.id) === a ? { ...r, 预热首笔字节: 579 } : r))
  void warming
  check('未预热完成不能发起回访', !runAction('browsersession', a, '发起回访').ok)
  check('预热完成成功', runAction('browsersession', a, '预热完成').ok)
  check('阶段为可正式测量', statusOf(a) === '可正式测量')
  check('发起回访成功', runAction('browsersession', a, '发起回访').ok)
  check('阶段为回访待复核', statusOf(a) === '回访待复核')
  // 还没有回访字节
  const noEvidence = runAction('browsersession', a, '复核通过')
  check('无回访字节时复核通过被拦（不能凭三段渲染认定）', !noEvidence.ok, noEvidence.message)
  saveRows('browsersession', listRows('browsersession').map((r) => Number(r.id) === a ? { ...r, 回访字节: 300 } : r))
  const approve = runAction('browsersession', a, '复核通过')
  check('300B<579B 复核通过', approve.ok && statusOf(a) === '回访完成', approve.message)
  const done = listRows('browsersession').find((r) => Number(r.id) === a)!
  check('回访完成后 pending=false', done.pending === false && done.abnormal === false)
}

console.log('\n场景2：并发标签页——A预热未结束时B开始预热，不能互办暖缓存')
{
  const a = makeSession('T-APP-2', '标签页A')
  const b = makeSession('T-APP-2', '标签页B')
  runAction('browsersession', a, '受理测量')
  runAction('browsersession', b, '受理测量')
  runAction('browsersession', a, '开始预热') // A 进入预热中（活跃）
  const bStart = runAction('browsersession', b, '开始预热')
  check('B 的开始预热动作被受理并改道', bStart.ok, bStart.message)
  check('B 落到待重新预热而非预热中', statusOf(b) === '待重新预热', `实际=${statusOf(b)}`)
  check('A 仍为预热中，未被B影响', statusOf(a) === '预热中')
  // B 在 A 仍活跃时确认重新预热应被拦
  const restartBlocked = runAction('browsersession', b, '确认重新预热')
  check('A 仍活跃时 B 确认重新预热被拦', !restartBlocked.ok, restartBlocked.message)
  // A 走完流程结束
  saveRows('browsersession', listRows('browsersession').map((r) => Number(r.id) === a ? { ...r, 预热首笔字节: 579 } : r))
  runAction('browsersession', a, '预热完成')
  runAction('browsersession', a, '发起回访')
  saveRows('browsersession', listRows('browsersession').map((r) => Number(r.id) === a ? { ...r, 回访字节: 300 } : r))
  runAction('browsersession', a, '复核通过')
  check('A 结束后为回访完成', statusOf(a) === '回访完成')
  // A 不再活跃，B 可确认重新预热
  const restartOk = runAction('browsersession', b, '确认重新预热')
  check('A 结束后 B 可确认重新预热', restartOk.ok && statusOf(b) === '预热中', restartOk.message)
}

console.log('\n场景3：禁用缓存回访仍579B，证据不成立，复核必须拦下')
{
  const c = makeSession('T-APP-3', '标签页A', { 缓存开关: '禁用缓存', 预热首笔字节: 579 })
  runAction('browsersession', c, '受理测量')
  runAction('browsersession', c, '开始预热')
  runAction('browsersession', c, '预热完成')
  runAction('browsersession', c, '发起回访')
  saveRows('browsersession', listRows('browsersession').map((r) => Number(r.id) === c ? { ...r, 回访字节: 579 } : r))
  const blocked = runAction('browsersession', c, '复核通过')
  check('禁用缓存且字节未下降，复核通过被拦', !blocked.ok, blocked.message)
  const row = listRows('browsersession').find((r) => Number(r.id) === c)!
  check('回访待复核挂异常', row.abnormal === true && row.status === '回访待复核')
  const mark = runAction('browsersession', c, '标记重新预热')
  check('可标记重新预热', mark.ok && statusOf(c) === '待重新预热', mark.message)
}

console.log('\n场景4：允许缓存但回访579B（只看到三段渲染），不能认定暖过')
{
  const d = makeSession('T-APP-4', '标签页A', { 预热首笔字节: 579 })
  runAction('browsersession', d, '受理测量')
  runAction('browsersession', d, '开始预热')
  runAction('browsersession', d, '预热完成')
  runAction('browsersession', d, '发起回访')
  saveRows('browsersession', listRows('browsersession').map((r) => Number(r.id) === d ? { ...r, 回访字节: 579, 渲染分段: '北坡/山脊/东谷' } : r))
  const blocked = runAction('browsersession', d, '复核通过')
  check('回访字节未严格小于预热，复核被拦', !blocked.ok, blocked.message)
}

console.log('\n场景5：观测阶段反映到预加载项待复核清单，确认预载门禁')
{
  // 用种子里的 PREF-0005（关联 BSES-0001，已回访完成且 579→300）
  const queue = loadPrefetchReviewQueue()
  const p5 = queue.find((q) => q.prefetch['登记编号'] === 'PREF-0005')!
  check('PREF-0005 暖缓存证据成立', p5.evidenceReady === true)
  const p6 = queue.find((q) => q.prefetch['登记编号'] === 'PREF-0006')!
  check('PREF-0006 证据未成立且有阻塞', p6.evidenceReady === false && p6.blocked > 0)
  // 门禁：PREF-0006 确认预载应被拦
  const p6Row = listRows('prefetch').find((r) => r['登记编号'] === 'PREF-0006')!
  const denied = runAction('prefetch', Number(p6Row.id), '确认预载')
  check('证据不足时确认预载被拦', !denied.ok, denied.message)
  // PREF-0005 应放行
  const p5Row = listRows('prefetch').find((r) => r['登记编号'] === 'PREF-0005')!
  const allowed = runAction('prefetch', Number(p5Row.id), '确认预载')
  check('证据成立时确认预载放行', allowed.ok, allowed.message)
  // 未挂接观测的历史条目 PREF-0001 不受门禁影响
  const p1Row = listRows('prefetch').find((r) => r['登记编号'] === 'PREF-0001')!
  const legacy = runAction('prefetch', Number(p1Row.id), '确认预载')
  check('未挂接观测的历史条目沿用原流转', legacy.ok, legacy.message)
}

console.log('\n场景6：状态越级动作被门禁拦截')
{
  const e = makeSession('T-APP-5', '标签页A')
  check('待受理不能预热完成', !runAction('browsersession', e, '预热完成').ok)
  check('待受理不能发起回访', !runAction('browsersession', e, '发起回访').ok)
  check('待受理不能复核通过', !runAction('browsersession', e, '复核通过').ok)
  runAction('browsersession', e, '受理测量')
  check('重复受理被拦', !runAction('browsersession', e, '受理测量').ok)
}

console.log('\n场景7：看板聚合与会话隔离字段')
{
  const board = loadObservationBoard()
  const t2b = board.find((i) => i.application === 'T-APP-2' && i.tab === '标签页B')
  check('看板标出并发会话', t2b !== undefined)
  const completed = board.filter((i) => i.phase === '回访完成' && i.hasEvidence)
  check('看板含证据成立的回访完成会话', completed.length >= 2)
  const aggs = listEntries('browsersession')
  check('列表可正常读取', aggs.total > 0)
}

console.log(`\n结果：${passed} 通过，${failed} 失败`)
if (failed > 0) process.exit(1)
