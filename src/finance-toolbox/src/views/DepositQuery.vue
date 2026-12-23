<template>
  <div>
    <!-- ==================== 参数表单 ==================== -->
    <template v-if="viewMode === 'form'">
      <el-alert
        v-if="libraryEmpty"
        type="warning"
        :closable="false"
        style="margin-bottom: 14px;"
      >
        <template #title>
          对账单库为空，请先前往「对账单中心」导入银行对账单后再生成查询单。
          <el-button size="small" type="primary" style="margin-left: 10px;" @click="$emit('go-statement')">前往对账单管理中心</el-button>
        </template>
      </el-alert>

      <div class="ft-card">
        <div class="ft-card-title">
          <span>查询参数</span>
          <div class="ft-section-actions">
            <input ref="extractInput" type="file" accept=".xlsx,.xls" style="display:none" @change="onExtractFile" />
            <el-button size="small" :loading="extracting" @click="extractInput && extractInput.click()">从 Excel 导入参数…</el-button>
            <el-button size="small" @click="openHistory">历史任务</el-button>
          </div>
        </div>

        <el-form label-width="110px" label-position="right" style="max-width: 860px;">
          <el-form-item label="项目名称" required>
            <el-input v-model="form.projectName" placeholder="请输入项目名称（用于生成查询单标题）" maxlength="200" />
          </el-form-item>
          <el-form-item label="保证金金额" required>
            <el-input v-model="form.depositAmount" placeholder="收比选保证金金额（元），如 5000" style="width: 260px;" />
            <span class="ft-hint" style="margin-left: 10px;">单位：元</span>
          </el-form-item>
          <el-form-item label="项目负责人" required>
            <el-input v-model="form.manager" placeholder="项目负责人姓名" style="width: 260px;" />
          </el-form-item>
          <el-form-item label="招标单位">
            <el-input v-model="form.tenderer" placeholder="默认：北京中交" style="width: 260px;" />
          </el-form-item>
          <el-form-item label="缴纳起止时间" required>
            <div style="width: 100%;">
              <div class="ft-row">
                <el-input v-model="form.startText" placeholder="起始时间，如 2026-07-17" style="width: 240px;" />
                <span class="ft-hint">至</span>
                <el-input v-model="form.endText" placeholder="截止时间，如 2026-08-15 或 2026-08-15 16:00" style="width: 280px;" />
              </div>
              <div class="ft-hint" style="margin-top: 6px;">
                时间支持 2026-01-01 / 2026/1/1 / 2026.1.1 等格式，起止均为闭区间；纯日期截止按当日 23:59:59 处理，精确到分钟按该分钟末处理。
              </div>
            </div>
          </el-form-item>
          <el-form-item label="投标单位名单" required>
            <div style="width: 100%;">
              <div v-for="(b, idx) in form.bidders" :key="idx" class="ft-row" style="margin-bottom: 8px;">
                <el-input v-model="form.bidders[idx]" :placeholder="`投标单位 ${idx + 1} 名称`" style="width: 460px;" />
                <el-button link type="danger" :disabled="form.bidders.length <= 1" @click="form.bidders.splice(idx, 1)">删除</el-button>
              </div>
              <el-button size="small" @click="form.bidders.push('')">+ 添加投标单位</el-button>
              <span class="ft-hint" style="margin-left: 10px;">将按名单逐家查询缴纳记录，至少保留 1 家</span>
            </div>
          </el-form-item>
          <el-form-item>
            <el-button type="primary" :loading="submitting" :disabled="libraryEmpty" @click="startFilter">开始筛选</el-button>
            <el-button @click="resetForm">清空</el-button>
          </el-form-item>
        </el-form>
      </div>
    </template>

    <!-- ==================== 查询结果预览 ==================== -->
    <template v-else-if="currentTask">
      <div class="ft-card">
        <div class="ft-card-title">
          <span>查询结果 · {{ taskParams.projectName }}</span>
          <div class="ft-section-actions">
            <el-button size="small" @click="backToForm">返回修改参数</el-button>
            <el-button size="small" @click="newQuery">新建查询</el-button>
            <el-button size="small" :loading="exporting" type="primary" @click="doExport">导出保证金查询单</el-button>
          </div>
        </div>
        <div class="ft-hint" style="line-height: 1.9;">
          招标单位：{{ taskParams.tenderer }}　|　保证金金额：{{ fmtAmount(taskParams.depositAmount) }} 元　|　项目负责人：{{ taskParams.manager }}<br />
          缴纳时间：{{ fmtIso(taskParams.startTime) }} 至 {{ fmtIso(taskParams.endTime) }}　|　投标单位：{{ (taskParams.bidders || []).length }} 家
          <span v-if="currentTask.updatedAt">　|　最近更新：{{ fmtIso(currentTask.updatedAt).slice(0, 16) }} {{ currentTask.updatedByName }}</span>
        </div>
      </div>

      <div class="ft-stats">
        <div class="ft-stat"><div class="label">命中记录数</div><div class="value">{{ stats.hitCount || 0 }}</div></div>
        <div class="ft-stat"><div class="label">已归属</div><div class="value is-success">{{ stats.matchedCount || 0 }}</div></div>
        <div class="ft-stat"><div class="label">待确认</div><div class="value" :class="stats.pendingCount ? 'is-warning' : ''">{{ stats.pendingCount || 0 }}</div></div>
        <div class="ft-stat"><div class="label">未缴纳单位</div><div class="value is-idle">{{ stats.unpaidCount || 0 }}</div></div>
      </div>

      <div v-if="taskWarnings.length" class="ft-card" style="border-color: #f1d8ad; background: #fffaf0;">
        <div class="ft-card-title" style="margin-bottom: 6px;"><span style="color: var(--ft-warning);">提示与警告（{{ taskWarnings.length }}）</span></div>
        <div v-for="(w, i) in taskWarnings" :key="i" class="ft-hint" style="color: var(--ft-warning);">· {{ w }}</div>
      </div>

      <div class="ft-card">
        <div class="ft-card-title">
          <span>查询明细（按投标单位排列）</span>
          <span class="ft-hint">待确认记录需双击「指定归属 / 忽略」处理后方可导出；已忽略记录不写入查询单</span>
        </div>
        <el-table :data="currentTask.data.rows" size="small" border style="width: 100%;">
          <el-table-column prop="seq" label="序号" width="56" align="center" />
          <el-table-column label="投标单位名称" min-width="220">
            <template #default="{ row }">
              <span>{{ row.status === 'pending' || row.status === 'ignored' ? (row.bidderName || '待确认') : row.bidderName }}</span>
              <div v-if="row.note" class="ft-hint" style="font-size: 11px; line-height: 1.4;">{{ row.note }}</div>
            </template>
          </el-table-column>
          <el-table-column label="交易时间" width="150">
            <template #default="{ row }">{{ row.record ? fmtIso(row.record.transactionTime) : '' }}</template>
          </el-table-column>
          <el-table-column label="对方单位" min-width="170" show-overflow-tooltip>
            <template #default="{ row }">{{ row.record ? row.record.counterparty : '' }}</template>
          </el-table-column>
          <el-table-column label="对方账号" min-width="150" show-overflow-tooltip>
            <template #default="{ row }">{{ row.record ? row.record.counterpartyAcct : '' }}</template>
          </el-table-column>
          <el-table-column label="转入金额" width="100" align="right">
            <template #default="{ row }">
              <span v-if="row.record" class="ft-amount-right">{{ fmtAmount(row.record.amountIn) }}</span>
            </template>
          </el-table-column>
          <el-table-column label="摘要 / 用途" min-width="150" show-overflow-tooltip>
            <template #default="{ row }">{{ row.record ? [row.record.abstract, row.record.purpose].filter(Boolean).join(' / ') : '' }}</template>
          </el-table-column>
          <el-table-column label="状态" width="86" align="center">
            <template #default="{ row }">
              <el-tag v-if="row.status === 'matched'" type="success" size="small">已归属</el-tag>
              <el-tag v-else-if="row.status === 'pending'" type="warning" size="small">待确认</el-tag>
              <el-tag v-else-if="row.status === 'unpaid'" type="info" size="small">未缴纳</el-tag>
              <el-tag v-else-if="row.status === 'ignored'" type="info" size="small">已忽略</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="122" align="center">
            <template #default="{ row }">
              <el-button
                v-if="row.status === 'pending' || row.status === 'ignored'"
                link
                type="primary"
                size="small"
                @click="openAssignDialog(row)"
              >指定归属 / 忽略</el-button>
              <span v-else class="ft-hint">—</span>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </template>

    <!-- 指定归属弹窗 -->
    <el-dialog v-model="assignVisible" title="指定归属 / 忽略" width="560px" :close-on-click-modal="false">
      <template v-if="assignRow">
        <div class="ft-hint" style="margin-bottom: 12px;">
          对方单位：<b>{{ assignRow.record ? assignRow.record.counterparty : '' }}</b>　
          转入金额：<b>{{ assignRow.record ? fmtAmount(assignRow.record.amountIn) : '' }}</b> 元　
          交易时间：{{ assignRow.record ? fmtIso(assignRow.record.transactionTime) : '' }}
          <div v-if="assignRow.note" style="margin-top: 4px; color: var(--ft-warning);">{{ assignRow.note }}</div>
        </div>
        <el-radio-group v-model="assignChoice" style="display:flex; flex-direction:column; align-items:flex-start; gap: 10px;">
          <el-radio v-for="b in (taskParams.bidders || [])" :key="b" :value="b">{{ b }}</el-radio>
          <el-radio value="__ignore__">忽略（与本项目无关，不写入查询单）</el-radio>
        </el-radio-group>
      </template>
      <template #footer>
        <el-button @click="assignVisible = false">取消</el-button>
        <el-button type="primary" :loading="assignSaving" @click="confirmAssign">确定</el-button>
      </template>
    </el-dialog>

    <!-- 历史任务 -->
    <el-drawer v-model="historyVisible" title="保证金查询历史任务" size="620px">
      <div v-loading="historyLoading">
        <div v-if="!historyList.length && !historyLoading" class="ft-empty">暂无历史任务</div>
        <div v-for="t in historyList" :key="t.id" class="ft-card" style="padding: 12px 14px;">
          <div style="display:flex; justify-content:space-between; gap:10px;">
            <div style="min-width:0;">
              <div style="font-weight:600; word-break:break-all;">{{ t.title }}</div>
              <div class="ft-hint" style="margin-top:4px;">
                {{ fmtIso(t.createdAt).slice(0, 16) }} · {{ t.createdByName || '—' }}
                <span v-if="t.updatedAt !== t.createdAt"> · 最近更新 {{ fmtIso(t.updatedAt).slice(0, 16) }} {{ t.updatedByName }}</span>
              </div>
              <div class="ft-hint" style="margin-top:4px;">
                金额 {{ fmtAmount(t.summary.depositAmount) }} 元 · 投标单位 {{ t.summary.bidderCount }} 家 · 已归属 {{ t.summary.matched }} · 待确认 {{ t.summary.pending }} · 未缴纳 {{ t.summary.unpaid }}
              </div>
            </div>
            <div class="ft-section-actions" style="align-items:flex-start; flex-shrink:0;">
              <el-button size="small" type="primary" @click="openHistoryTask(t)">打开</el-button>
              <el-button size="small" type="danger" plain @click="removeHistoryTask(t)">删除</el-button>
            </div>
          </div>
        </div>
      </div>
    </el-drawer>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { apiRequest, uploadRequest, downloadFile } from '../services/api'

defineEmits(['go-statement'])

const libraryEmpty = ref(false)
const extracting = ref(false)
const submitting = ref(false)
const exporting = ref(false)
const extractInput = ref(null)

const form = reactive({
  projectName: '',
  depositAmount: '',
  manager: '',
  startText: '',
  endText: '',
  bidders: [''],
  tenderer: '北京中交'
})

const viewMode = ref('form')
const currentTask = ref(null)

const taskParams = computed(() => (currentTask.value && currentTask.value.data && currentTask.value.data.params) || {})
const taskWarnings = computed(() => (currentTask.value && currentTask.value.data && currentTask.value.data.warnings) || [])
const stats = computed(() => {
  const s = (currentTask.value && currentTask.value.data && currentTask.value.data.stats) || {}
  const rows = (currentTask.value && currentTask.value.data && currentTask.value.data.rows) || []
  return {
    hitCount: s.hitCount || 0,
    matchedCount: rows.filter((r) => r.status === 'matched').length,
    pendingCount: rows.filter((r) => r.status === 'pending').length,
    unpaidCount: rows.filter((r) => r.status === 'unpaid').length
  }
})

const assignVisible = ref(false)
const assignRow = ref(null)
const assignChoice = ref('')
const assignSaving = ref(false)

const historyVisible = ref(false)
const historyLoading = ref(false)
const historyList = ref([])

function fmtIso(s) {
  if (!s) return ''
  return String(s).replace('T', ' ').replace(/\.\d+Z?$/, '').replace(/Z$/, '').slice(0, 19)
}
function fmtAmount(v) {
  if (v === null || v === undefined || v === '') return ''
  const n = Number(v)
  if (!Number.isFinite(n)) return String(v)
  return n.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
}

async function checkLibrary() {
  try {
    const res = await apiRequest('/statements/statistics')
    libraryEmpty.value = !(res.statistics && res.statistics.totalRecords > 0)
  } catch { /* ignore */ }
}

function resetForm() {
  form.projectName = ''
  form.depositAmount = ''
  form.manager = ''
  form.startText = ''
  form.endText = ''
  form.bidders = ['']
  form.tenderer = '北京中交'
}

function newQuery() {
  currentTask.value = null
  viewMode.value = 'form'
  checkLibrary()
}

function backToForm() {
  // 用当前任务的参数回填（若来自历史任务也与任务一致）
  const p = taskParams.value
  if (p && p.projectName) {
    form.projectName = p.projectName || ''
    form.depositAmount = p.depositAmount !== undefined ? String(p.depositAmount) : ''
    form.manager = p.manager || ''
    form.startText = (currentTask.value.data.paramsInput && currentTask.value.data.paramsInput.startText) || fmtIso(p.startTime).slice(0, 10)
    form.endText = (currentTask.value.data.paramsInput && currentTask.value.data.paramsInput.endText) || fmtIso(p.endTime).slice(0, 16)
    form.bidders = (p.bidders || []).slice()
    form.tenderer = p.tenderer || '北京中交'
  }
  viewMode.value = 'form'
}

async function onExtractFile(ev) {
  const file = ev.target.files && ev.target.files[0]
  ev.target.value = ''
  if (!file) return
  extracting.value = true
  try {
    const fd = new FormData()
    fd.append('file', file)
    const res = await uploadRequest('/deposit/extract-params', fd)
    const p = res.params || {}
    form.projectName = p.projectName || ''
    form.depositAmount = p.depositAmount !== undefined && p.depositAmount !== null ? String(p.depositAmount) : ''
    form.manager = p.manager || ''
    form.startText = p.startText || ''
    form.endText = p.endText || ''
    form.bidders = (p.bidders && p.bidders.length) ? p.bidders.slice() : ['']
    ElMessage.success('已从文件导入查询参数，请核对后开始筛选')
    if (p.warnings && p.warnings.length) {
      ElMessage.warning(p.warnings.join('；'))
    }
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    extracting.value = false
  }
}

async function startFilter() {
  const bidders = form.bidders.map((b) => String(b || '').trim()).filter(Boolean)
  if (!form.projectName.trim()) { ElMessage.warning('请填写项目名称'); return }
  if (!String(form.depositAmount).trim()) { ElMessage.warning('请填写保证金金额'); return }
  if (!form.manager.trim()) { ElMessage.warning('请填写项目负责人'); return }
  if (!form.startText.trim() || !form.endText.trim()) { ElMessage.warning('请填写缴纳起止时间'); return }
  if (!bidders.length) { ElMessage.warning('至少填写一家投标单位'); return }
  submitting.value = true
  try {
    const res = await apiRequest('/deposit/tasks', {
      method: 'POST',
      body: {
        projectName: form.projectName.trim(),
        depositAmount: form.depositAmount,
        manager: form.manager.trim(),
        startText: form.startText,
        endText: form.endText,
        bidders,
        tenderer: form.tenderer
      }
    })
    currentTask.value = res.task
    viewMode.value = 'preview'
    const p = (res.task.data && res.task.data.stats && res.task.data.stats.pendingCount) || 0
    ElMessage.success(`筛选完成：命中 ${res.task.data.stats.hitCount} 条，自动归属 ${res.task.data.stats.matchedCount} 条${p ? `，待确认 ${p} 条` : ''}`)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    submitting.value = false
  }
}

function openAssignDialog(row) {
  assignRow.value = row
  assignChoice.value = '__ignore__'
  assignVisible.value = true
}

async function confirmAssign() {
  if (!assignRow.value || !currentTask.value) return
  if (!assignChoice.value) { ElMessage.warning('请选择归属单位或忽略'); return }
  assignSaving.value = true
  try {
    const body = assignChoice.value === '__ignore__'
      ? { seq: assignRow.value.seq, action: 'ignore' }
      : { seq: assignRow.value.seq, action: 'assign', bidderName: assignChoice.value }
    const res = await apiRequest(`/deposit/tasks/${currentTask.value.id}/actions`, { method: 'POST', body })
    currentTask.value = res.task
    assignVisible.value = false
    ElMessage.success(assignChoice.value === '__ignore__' ? '已忽略，该记录不会写入查询单' : `已归属至「${assignChoice.value}」`)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    assignSaving.value = false
  }
}

async function doExport() {
  if (!currentTask.value) return
  if (stats.value.pendingCount > 0) {
    ElMessage.error(`还有 ${stats.value.pendingCount} 条记录待确认，请为其指定归属单位，或选择忽略（与本项目无关）`)
    return
  }
  exporting.value = true
  try {
    const fallback = `${(taskParams.value.projectName || '未命名项目')}+保证金查询单.xlsx`
    const filename = await downloadFile(`/deposit/tasks/${currentTask.value.id}/export`, { method: 'POST', fallbackName: fallback })
    ElMessage.success(`已导出：${filename}`)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    exporting.value = false
  }
}

async function loadHistory() {
  historyLoading.value = true
  try {
    const res = await apiRequest('/deposit/tasks')
    historyList.value = res.tasks || []
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    historyLoading.value = false
  }
}
function openHistory() {
  historyVisible.value = true
  loadHistory()
}
async function openHistoryTask(t) {
  try {
    const res = await apiRequest(`/deposit/tasks/${t.id}`)
    currentTask.value = res.task
    viewMode.value = 'preview'
    historyVisible.value = false
  } catch (e) {
    ElMessage.error(e.message)
    loadHistory()
  }
}
async function removeHistoryTask(t) {
  try {
    await ElMessageBox.confirm(`确认删除历史任务「${t.title}」？删除后不可恢复。`, '删除历史任务', { type: 'warning' })
  } catch { return }
  try {
    await apiRequest(`/deposit/tasks/${t.id}`, { method: 'DELETE' })
    ElMessage.success('已删除')
    if (currentTask.value && currentTask.value.id === t.id) {
      currentTask.value = null
      viewMode.value = 'form'
    }
    loadHistory()
  } catch (e) {
    ElMessage.error(e.message)
  }
}

onMounted(() => { checkLibrary() })
</script>
