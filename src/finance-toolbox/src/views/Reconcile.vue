<template>
  <div>
    <!-- ==================== 导入 ==================== -->
    <template v-if="mode === 'import'">
      <div class="ft-card">
        <div class="ft-card-title">
          <span>银行回单核对 · 导入数据</span>
          <div class="ft-section-actions">
            <el-button size="small" @click="openHistory">历史任务</el-button>
          </div>
        </div>
        <el-form label-width="110px" label-position="right" style="max-width: 900px;">
          <el-form-item label="银行回单">
            <div style="width: 100%;">
              <el-radio-group v-model="bankMode" style="margin-bottom: 10px;">
                <el-radio-button value="file">上传银行回单文件</el-radio-button>
                <el-radio-button value="library">从对账单库选取</el-radio-button>
              </el-radio-group>
              <div v-if="bankMode === 'file'">
                <el-upload
                  :auto-upload="false"
                  :file-list="bankFileList"
                  :limit="1"
                  :on-change="onBankChange"
                  :on-remove="onBankRemove"
                  accept=".xlsx,.xls"
                >
                  <el-button size="small">选择银行回单文件</el-button>
                  <template #tip>
                    <div class="ft-upload-tip">标准银行对账单单据（自动识别交易时间、借贷标志、转出/转入金额、摘要、附言、对方单位等列）</div>
                  </template>
                </el-upload>
              </div>
              <div v-else>
                <div class="ft-row">
                  <el-date-picker
                    v-model="bankRange"
                    type="daterange"
                    value-format="YYYY-MM-DD"
                    start-placeholder="开始日期"
                    end-placeholder="截止日期"
                    style="width: 280px;"
                  />
                  <span class="ft-hint">从「对账单中心」已入库流水中按交易时间范围选取</span>
                </div>
              </div>
            </div>
          </el-form-item>
          <el-form-item label="用友记录" required>
            <el-upload
              :auto-upload="false"
              :file-list="accFileList"
              :limit="1"
              :on-change="onAccChange"
              :on-remove="onAccRemove"
              accept=".xlsx,.xls"
            >
              <el-button size="small">选择用友记录文件</el-button>
              <template #tip>
                <div class="ft-upload-tip">首行为表头，需包含列：月、日、方向、借方、贷方、凭证号数、摘要</div>
              </template>
            </el-upload>
          </el-form-item>
          <el-form-item label="匹配分数阈值">
            <el-input-number v-model="minScore" :min="0" :max="100" :step="5" style="width: 140px;" />
            <span class="ft-hint" style="margin-left: 10px;">默认 60，越高越严格</span>
          </el-form-item>
          <el-form-item>
            <el-button type="primary" :loading="submitting" @click="startReconcile">开始核对</el-button>
          </el-form-item>
        </el-form>
      </div>
    </template>

    <!-- ==================== 核对结果 ==================== -->
    <template v-else-if="task">
      <div class="ft-card">
        <div class="ft-card-title">
          <span>核对结果 · {{ task.data.bankSourceLabel }} vs {{ task.data.accountingName }}</span>
          <div class="ft-section-actions">
            <el-button size="small" @click="backToImport">返回导入</el-button>
            <el-button size="small" type="primary" :loading="exporting" @click="exportZip">导出结果</el-button>
          </div>
        </div>
        <div class="ft-hint">
          匹配分数阈值：{{ task.data.minScore }}　|　创建：{{ fmtIso(task.createdAt).slice(0, 16) }} {{ task.createdByName || '' }}
        </div>
      </div>

      <div class="ft-stats">
        <div class="ft-stat"><div class="label">银行回单总数</div><div class="value">{{ d.stats.totalBank || 0 }}</div></div>
        <div class="ft-stat"><div class="label">用友记录总数</div><div class="value">{{ d.stats.totalAccounting || 0 }}</div></div>
        <div class="ft-stat"><div class="label">成功匹配</div><div class="value is-success">{{ d.stats.matchedCount || 0 }}</div></div>
        <div class="ft-stat"><div class="label">未匹配银行回单</div><div class="value" :class="d.stats.unmatchedBankCount ? 'is-danger' : ''">{{ d.stats.unmatchedBankCount || 0 }}</div></div>
        <div class="ft-stat"><div class="label">未匹配用友记录</div><div class="value" :class="d.stats.unmatchedAccountingCount ? 'is-danger' : ''">{{ d.stats.unmatchedAccountingCount || 0 }}</div></div>
      </div>

      <div class="ft-card">
        <el-tabs v-model="activeTab">
          <el-tab-pane :label="`匹配结果 (${(d.matches || []).length})`" name="matches">
            <el-table :data="d.matches || []" size="small" border max-height="560" style="width: 100%;">
              <el-table-column v-for="c in matchColumns" :key="c.prop" :prop="c.prop" :label="c.label" :min-width="c.minWidth" :width="c.width" :align="c.align || 'left'" show-overflow-tooltip />
            </el-table>
            <div v-if="!(d.matches || []).length" class="ft-empty">没有达到阈值的匹配结果</div>
          </el-tab-pane>
          <el-tab-pane :label="`未匹配银行 (${(d.unmatchedBank || []).length})`" name="ub">
            <el-table :data="d.unmatchedBank || []" size="small" border max-height="560" style="width: 100%;">
              <el-table-column v-for="c in bankColumns" :key="c.prop" :prop="c.prop" :label="c.label" :min-width="c.minWidth" :width="c.width" :align="c.align || 'left'" show-overflow-tooltip />
            </el-table>
            <div v-if="!(d.unmatchedBank || []).length" class="ft-empty">没有未匹配的银行回单</div>
          </el-tab-pane>
          <el-tab-pane :label="`未匹配用友 (${(d.unmatchedAccounting || []).length})`" name="ua">
            <el-table :data="d.unmatchedAccounting || []" size="small" border max-height="560" style="width: 100%;">
              <el-table-column v-for="c in accColumns" :key="c.prop" :prop="c.prop" :label="c.label" :min-width="c.minWidth" :width="c.width" :align="c.align || 'left'" show-overflow-tooltip />
            </el-table>
            <div v-if="!(d.unmatchedAccounting || []).length" class="ft-empty">没有未匹配的用友记录</div>
          </el-tab-pane>
          <el-tab-pane label="核对报告" name="report">
            <pre class="ft-pre">{{ d.report }}</pre>
          </el-tab-pane>
        </el-tabs>
      </div>
    </template>

    <!-- 历史任务 -->
    <el-drawer v-model="historyVisible" title="银行回单核对历史任务" size="620px">
      <div v-loading="historyLoading">
        <div v-if="!historyList.length && !historyLoading" class="ft-empty">暂无历史任务</div>
        <div v-for="t in historyList" :key="t.id" class="ft-card" style="padding: 12px 14px;">
          <div style="display:flex; justify-content:space-between; gap:10px;">
            <div style="min-width:0;">
              <div style="font-weight:600; word-break:break-all;">{{ t.title }}</div>
              <div class="ft-hint" style="margin-top:4px;">{{ fmtIso(t.createdAt).slice(0, 16) }} · {{ t.createdByName || '—' }}</div>
              <div class="ft-hint" style="margin-top:4px;">
                银行 {{ t.summary.totalBank }} 条 · 用友 {{ t.summary.totalAccounting }} 条 · 匹配 {{ t.summary.matchedCount }} · 未匹配银行 {{ t.summary.unmatchedBankCount }} · 未匹配用友 {{ t.summary.unmatchedAccountingCount }} · 阈值 {{ t.summary.minScore }}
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
import { ref, computed, onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { apiRequest, uploadRequest, downloadFile } from '../services/api'

const mode = ref('import')
const bankMode = ref('file')
const bankFileList = ref([])
const bankFile = ref(null)
const bankRange = ref([])
const accFileList = ref([])
const accFile = ref(null)
const minScore = ref(60)
const submitting = ref(false)
const exporting = ref(false)

const task = ref(null)
const activeTab = ref('matches')
const historyVisible = ref(false)
const historyLoading = ref(false)
const historyList = ref([])

const d = computed(() => (task.value && task.value.data) || {})
const matchColumns = [
  { prop: '匹配分数', label: '分数', width: 60, align: 'center' },
  { prop: '银行回单日期', label: '银行回单日期', width: 150 },
  { prop: '银行对方单位', label: '银行对方单位', minWidth: 160 },
  { prop: '银行金额', label: '银行金额', width: 100, align: 'right' },
  { prop: '银行借贷', label: '银行借贷', width: 72 },
  { prop: '银行摘要', label: '银行摘要', minWidth: 110 },
  { prop: '银行附言', label: '银行附言', minWidth: 110 },
  { prop: '用友日期', label: '用友日期', width: 100 },
  { prop: '用友凭证号', label: '用友凭证号', width: 90 },
  { prop: '用友金额', label: '用友金额', width: 100, align: 'right' },
  { prop: '用友借贷', label: '用友借贷', width: 72 },
  { prop: '用友摘要', label: '用友摘要', minWidth: 150 },
  { prop: '匹配原因', label: '匹配原因', minWidth: 260 }
]
const bankColumns = [
  { prop: '银行回单日期', label: '银行回单日期', width: 150 },
  { prop: '银行金额', label: '银行金额', width: 110, align: 'right' },
  { prop: '银行借贷', label: '银行借贷', width: 80 },
  { prop: '银行摘要', label: '银行摘要', minWidth: 150 },
  { prop: '银行附言', label: '银行附言', minWidth: 150 },
  { prop: '银行对方单位', label: '银行对方单位', minWidth: 220 }
]
const accColumns = [
  { prop: '用友日期', label: '用友日期', width: 110 },
  { prop: '用友凭证号', label: '用友凭证号', width: 100 },
  { prop: '用友金额', label: '用友金额', width: 110, align: 'right' },
  { prop: '用友借贷', label: '用友借贷', width: 80 },
  { prop: '用友摘要', label: '用友摘要', minWidth: 220 }
]

function fmtIso(s) {
  if (!s) return ''
  return String(s).replace('T', ' ').replace(/\.\d+Z?$/, '').replace(/Z$/, '').slice(0, 19)
}

function onBankChange(f, fileList) { bankFileList.value = fileList; bankFile.value = f.raw || null }
function onBankRemove(f, fileList) { bankFileList.value = fileList; bankFile.value = null }
function onAccChange(f, fileList) { accFileList.value = fileList; accFile.value = f.raw || null }
function onAccRemove(f, fileList) { accFileList.value = fileList; accFile.value = null }

function resetImport() {
  bankFileList.value = []
  bankFile.value = null
  accFileList.value = []
  accFile.value = null
  bankRange.value = []
  minScore.value = 60
}

async function startReconcile() {
  if (!accFile.value) { ElMessage.warning('请选择用友记录文件'); return }
  if (bankMode.value === 'file' && !bankFile.value) { ElMessage.warning('请选择银行回单文件'); return }
  if (bankMode.value === 'library' && (!bankRange.value || bankRange.value.length !== 2)) { ElMessage.warning('请选择对账单库的时间范围'); return }
  submitting.value = true
  try {
    const fd = new FormData()
    if (bankMode.value === 'file') fd.append('bankFile', bankFile.value)
    else { fd.append('bankStart', bankRange.value[0]); fd.append('bankEnd', bankRange.value[1]) }
    fd.append('accountingFile', accFile.value)
    fd.append('minScore', String(minScore.value))
    const res = await uploadRequest('/reconcile/tasks', fd)
    task.value = res.task
    mode.value = 'result'
    activeTab.value = 'matches'
    const s = res.task.data.stats
    ElMessage.success(`核对完成：匹配 ${s.matchedCount} 条，未匹配银行 ${s.unmatchedBankCount} 条，未匹配用友 ${s.unmatchedAccountingCount} 条`)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    submitting.value = false
  }
}

function backToImport() {
  mode.value = 'import'
  task.value = null
  resetImport()
}

async function exportZip() {
  if (!task.value) return
  exporting.value = true
  try {
    const d2 = new Date()
    const ymd = `${d2.getFullYear()}${String(d2.getMonth() + 1).padStart(2, '0')}${String(d2.getDate()).padStart(2, '0')}`
    const filename = await downloadFile(`/reconcile/tasks/${task.value.id}/export`, { fallbackName: `银行回单核对_${ymd}.zip` })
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
    const res = await apiRequest('/reconcile/tasks')
    historyList.value = res.tasks || []
  } catch (e) { ElMessage.error(e.message) } finally { historyLoading.value = false }
}
function openHistory() {
  historyVisible.value = true
  loadHistory()
}
async function openHistoryTask(t) {
  try {
    const res = await apiRequest(`/reconcile/tasks/${t.id}`)
    task.value = res.task
    mode.value = 'result'
    activeTab.value = 'matches'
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
    await apiRequest(`/reconcile/tasks/${t.id}`, { method: 'DELETE' })
    ElMessage.success('已删除')
    if (task.value && task.value.id === t.id) backToImport()
    loadHistory()
  } catch (e) { ElMessage.error(e.message) }
}

onMounted(() => {})
</script>
