<template>
  <div>
    <!-- ==================== 导入 ==================== -->
    <template v-if="mode === 'import'">
      <div class="ft-card">
        <div class="ft-card-title">
          <span>回款关联 · 导入数据</span>
          <div class="ft-section-actions">
            <el-button size="small" @click="openHistory">历史任务</el-button>
          </div>
        </div>

        <el-form label-width="110px" label-position="right" style="max-width: 900px;">
          <el-form-item label="银行对账单">
            <div style="width: 100%;">
              <el-radio-group v-model="bankMode" style="margin-bottom: 10px;">
                <el-radio-button value="file">上传对账单文件</el-radio-button>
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
                  <el-button size="small">选择银行对账单</el-button>
                  <template #tip>
                    <div class="ft-upload-tip">需包含：交易时间、借贷标志、转入金额、对方单位（仅处理「贷」且转入金额大于 0 的记录）</div>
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
                  <span class="ft-hint">从「对账单中心」已入库流水中按交易时间范围选取「贷」方记录</span>
                </div>
              </div>
            </div>
          </el-form-item>

          <el-form-item label="部门台账">
            <div style="width: 100%;">
              <el-upload
                :auto-upload="false"
                :file-list="ledgerFileList"
                :on-change="onLedgerChange"
                :on-remove="onLedgerRemove"
                multiple
                accept=".xlsx,.xls"
              >
                <el-button size="small">添加部门台账（可多个）</el-button>
                <template #tip>
                  <div class="ft-upload-tip">自动识别含「中标单位」「咨询费金额」列的工作表，支持合并单元格与多 Sheet；已填写「咨询费到账时间」的行自动跳过</div>
                </template>
              </el-upload>
            </div>
          </el-form-item>

          <el-form-item>
            <el-button type="primary" :loading="submitting" @click="startMatch">开始匹配</el-button>
          </el-form-item>
        </el-form>
      </div>
    </template>

    <!-- ==================== 匹配结果 ==================== -->
    <template v-else-if="task">
      <div class="ft-card">
        <div class="ft-card-title">
          <span>匹配结果 · {{ task.data.bankSourceLabel }}</span>
          <div class="ft-section-actions">
            <span v-if="saving" class="ft-hint">保存中…</span>
            <el-button size="small" @click="backToImport">返回导入</el-button>
            <el-button size="small" type="primary" :loading="exporting" @click="exportReport">导出报告</el-button>
            <el-button size="small" :loading="writingBack" @click="doWriteback">更新台账</el-button>
          </div>
        </div>
        <div class="ft-hint">
          台账文件：{{ ledgerFilesLabel }}　|　创建：{{ fmtIso(task.createdAt).slice(0, 16) }} {{ task.createdByName || '' }}
          <span v-if="task.updatedAt !== task.createdAt">　|　最近更新：{{ fmtIso(task.updatedAt).slice(0, 16) }} {{ task.updatedByName }}</span>
        </div>
      </div>

      <div class="ft-stats">
        <div class="ft-stat"><div class="label">已匹配</div><div class="value is-success">{{ counts.matched }}</div></div>
        <div class="ft-stat"><div class="label">待确认</div><div class="value" :class="counts.pending ? 'is-warning' : ''">{{ counts.pending }}</div></div>
        <div class="ft-stat"><div class="label">未匹配</div><div class="value" :class="counts.unmatched ? 'is-danger' : ''">{{ counts.unmatched }}</div></div>
        <div class="ft-stat"><div class="label">已勾选确认</div><div class="value">{{ counts.confirmed }}</div></div>
      </div>

      <div class="ft-card">
        <el-tabs v-model="activeTab">
          <!-- 已匹配 -->
          <el-tab-pane :label="`已匹配 (${counts.matched})`" name="matched">
            <div class="ft-hint" style="margin-bottom: 8px;">勾选确认的结果才可回写台账；导出报告中的「已匹配」仅统计已勾选确认的记录</div>
            <el-table :data="matchedRows" size="small" border style="width: 100%;">
              <el-table-column label="确认" width="58" align="center">
                <template #default="{ row }">
                  <el-checkbox v-model="row.isConfirmed" @change="onToggleConfirm(row)" />
                </template>
              </el-table-column>
              <el-table-column label="交易时间" width="128">
                <template #default="{ row }">{{ fmtIso(row.bankRecord.transactionTime).slice(0, 16) }}</template>
              </el-table-column>
              <el-table-column label="对方单位" min-width="160" show-overflow-tooltip>
                <template #default="{ row }">{{ row.bankRecord.counterparty }}</template>
              </el-table-column>
              <el-table-column label="转入金额" width="100" align="right">
                <template #default="{ row }"><span class="ft-amount-right">{{ fmtAmount(row.bankRecord.amount) }}</span></template>
              </el-table-column>
              <el-table-column label="业主单位" min-width="160" show-overflow-tooltip>
                <template #default="{ row }">{{ ledgerOf(row).owner }}</template>
              </el-table-column>
              <el-table-column label="合同名称" min-width="130" show-overflow-tooltip>
                <template #default="{ row }">{{ ledgerOf(row).contractName }}</template>
              </el-table-column>
              <el-table-column label="子项目名称" min-width="110" show-overflow-tooltip>
                <template #default="{ row }">{{ ledgerOf(row).subProjectName }}</template>
              </el-table-column>
              <el-table-column label="咨询费金额" width="100" align="right">
                <template #default="{ row }"><span class="ft-amount-right">{{ fmtAmount(ledgerOf(row).feeAmount) }}</span></template>
              </el-table-column>
              <el-table-column label="置信度" width="72" align="center">
                <template #default="{ row }"><span class="ft-tag-success">{{ fmtConf(row.confidence) }}</span></template>
              </el-table-column>
              <el-table-column prop="matchReason" label="匹配原因" min-width="200" show-overflow-tooltip />
              <el-table-column label="台账来源" width="140" show-overflow-tooltip>
                <template #default="{ row }">{{ ledgerOf(row).fileName }}</template>
              </el-table-column>
            </el-table>
          </el-tab-pane>

          <!-- 待确认 -->
          <el-tab-pane :label="`待确认 (${counts.pending})`" name="pending">
            <div class="ft-hint" style="margin-bottom: 8px;">确认匹配后可回写台账；忽略的记录不参与回写与报告「已匹配」</div>
            <el-table :data="pendingRows" size="small" border style="width: 100%;">
              <el-table-column label="交易时间" width="128">
                <template #default="{ row }">{{ fmtIso(row.bankRecord.transactionTime).slice(0, 16) }}</template>
              </el-table-column>
              <el-table-column label="对方单位" min-width="160" show-overflow-tooltip>
                <template #default="{ row }">{{ row.bankRecord.counterparty }}</template>
              </el-table-column>
              <el-table-column label="转入金额" width="100" align="right">
                <template #default="{ row }"><span class="ft-amount-right">{{ fmtAmount(row.bankRecord.amount) }}</span></template>
              </el-table-column>
              <el-table-column label="建议台账（业主单位）" min-width="160" show-overflow-tooltip>
                <template #default="{ row }">{{ ledgerOf(row).owner }}</template>
              </el-table-column>
              <el-table-column label="合同 / 子项目" min-width="150" show-overflow-tooltip>
                <template #default="{ row }">{{ [ledgerOf(row).contractName, ledgerOf(row).subProjectName].filter(Boolean).join(' / ') }}</template>
              </el-table-column>
              <el-table-column label="咨询费金额" width="100" align="right">
                <template #default="{ row }"><span class="ft-amount-right">{{ fmtAmount(ledgerOf(row).feeAmount) }}</span></template>
              </el-table-column>
              <el-table-column label="置信度" width="72" align="center">
                <template #default="{ row }">
                  <span :class="row.confidence >= 80 ? 'ft-tag-success' : (row.confidence >= 50 ? 'ft-tag-warning' : 'ft-tag-danger')">{{ fmtConf(row.confidence) }}</span>
                </template>
              </el-table-column>
              <el-table-column prop="matchReason" label="匹配原因" min-width="210" show-overflow-tooltip />
              <el-table-column label="状态" width="82" align="center">
                <template #default="{ row }">
                  <el-tag v-if="row.isConfirmed" type="success" size="small">已确认</el-tag>
                  <el-tag v-else-if="row.isIgnored" type="info" size="small">已忽略</el-tag>
                  <el-tag v-else type="warning" size="small">待确认</el-tag>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="170" align="center" fixed="right">
                <template #default="{ row }">
                  <template v-if="!row.isConfirmed && !row.isIgnored">
                    <el-button link type="primary" size="small" @click="confirmPending(row)">确认匹配</el-button>
                    <el-button link type="danger" size="small" @click="ignorePending(row)">忽略此项</el-button>
                  </template>
                  <template v-else-if="row.isConfirmed">
                    <el-button link type="warning" size="small" @click="ignorePending(row)">取消确认</el-button>
                  </template>
                  <template v-else>
                    <el-button link type="primary" size="small" @click="confirmPending(row)">恢复确认</el-button>
                  </template>
                </template>
              </el-table-column>
            </el-table>
          </el-tab-pane>

          <!-- 未匹配 -->
          <el-tab-pane :label="`未匹配 (${counts.unmatched})`" name="unmatched">
            <div class="ft-hint" style="margin-bottom: 8px;">可对未匹配的银行记录「手动关联」到台账中的某条记录</div>
            <el-table :data="unmatchedRows" size="small" border style="width: 100%;">
              <el-table-column label="交易时间" width="128">
                <template #default="{ row }">{{ fmtIso(row.bankRecord.transactionTime).slice(0, 16) }}</template>
              </el-table-column>
              <el-table-column label="对方单位" min-width="200" show-overflow-tooltip>
                <template #default="{ row }">{{ row.bankRecord.counterparty }}</template>
              </el-table-column>
              <el-table-column label="转入金额" width="110" align="right">
                <template #default="{ row }"><span class="ft-amount-right">{{ fmtAmount(row.bankRecord.amount) }}</span></template>
              </el-table-column>
              <el-table-column label="摘要" min-width="140" show-overflow-tooltip>
                <template #default="{ row }">{{ row.bankRecord.abstract }}</template>
              </el-table-column>
              <el-table-column label="附言" min-width="140" show-overflow-tooltip>
                <template #default="{ row }">{{ row.bankRecord.remarks }}</template>
              </el-table-column>
              <el-table-column label="凭证号" width="90" prop="bankRecord.voucherNo" />
              <el-table-column label="来源" min-width="150" show-overflow-tooltip>
                <template #default="{ row }">{{ row.bankRecord.fileName }} 第{{ row.bankRecord.rowIndex }}行</template>
              </el-table-column>
              <el-table-column label="操作" width="100" align="center" fixed="right">
                <template #default="{ row }">
                  <el-button link type="primary" size="small" @click="openManual(row)">手动关联</el-button>
                </template>
              </el-table-column>
            </el-table>
          </el-tab-pane>
        </el-tabs>
      </div>
    </template>

    <!-- 手动关联弹窗 -->
    <el-dialog v-model="manualVisible" title="手动关联台账记录" width="760px" :close-on-click-modal="false">
      <div v-if="manualRow" class="ft-hint" style="margin-bottom: 10px;">
        银行记录：{{ manualRow.bankRecord.counterparty }} · 转入金额 <b>{{ fmtAmount(manualRow.bankRecord.amount) }}</b> 元 · {{ fmtIso(manualRow.bankRecord.transactionTime).slice(0, 16) }}
      </div>
      <el-input v-model="manualSearch" clearable placeholder="搜索中标单位 / 合同名称 / 子项目名称" style="margin-bottom: 10px;" />
      <div class="ft-dialog-list">
        <div v-if="!filteredLedgerPool.length" class="ft-empty">没有符合条件的台账记录</div>
        <div
          v-for="(l, i) in filteredLedgerPool"
          :key="i"
          class="ft-bidder-item"
          :style="manualSelected === l ? 'border-color: var(--brand-primary); background: #f5f9ff;' : ''"
          @click="manualSelected = l"
        >
          <div style="min-width: 0;">
            <div class="main">{{ l.owner }}</div>
            <div class="sub">
              {{ [l.contractName, l.subProjectName].filter(Boolean).join(' / ') || '（未填写合同/子项目）' }}
              · 咨询费 {{ l.feeType === 'rate' ? '按费率' : fmtAmount(l.feeAmount) + ' 元' }}
              · 约定收款 {{ l.expectedDate ? fmtIso(l.expectedDate).slice(0, 10) : '—' }}
            </div>
            <div class="sub">{{ l.fileName }} · {{ l.sheetName }} 第{{ l.rowIndex }}行</div>
          </div>
          <el-tag v-if="manualSelected === l" type="primary" size="small">已选择</el-tag>
        </div>
      </div>
      <template #footer>
        <el-button @click="manualVisible = false">取消</el-button>
        <el-button type="primary" :loading="manualSaving" :disabled="!manualSelected" @click="confirmManual">确定关联</el-button>
      </template>
    </el-dialog>

    <!-- 历史任务 -->
    <el-drawer v-model="historyVisible" title="回款关联历史任务" size="620px">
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
                共 {{ t.summary.total }} 条 · 已匹配 {{ t.summary.matched }} · 待确认 {{ t.summary.pending }} · 未匹配 {{ t.summary.unmatched }} · 已勾选 {{ t.summary.confirmed }} · 台账 {{ t.summary.ledgerCount }} 份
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
const ledgerFileList = ref([])
const ledgerFiles = ref([])
const submitting = ref(false)

const task = ref(null)
const activeTab = ref('matched')
const saving = ref(false)
const exporting = ref(false)
const writingBack = ref(false)

const manualVisible = ref(false)
const manualRow = ref(null)
const manualSearch = ref('')
const manualSelected = ref(null)
const manualSaving = ref(false)

const historyVisible = ref(false)
const historyLoading = ref(false)
const historyList = ref([])

const results = computed(() => (task.value && task.value.data && task.value.data.results) || [])
const matchedRows = computed(() => results.value.filter((r) => r.status === 'matched'))
const pendingRows = computed(() => results.value.filter((r) => r.status === 'pending'))
const unmatchedRows = computed(() => results.value.filter((r) => r.status === 'unmatched'))
const counts = computed(() => ({
  matched: matchedRows.value.length,
  pending: pendingRows.value.length,
  unmatched: unmatchedRows.value.length,
  confirmed: results.value.filter((r) => r.isConfirmed).length
}))
const ledgerPool = computed(() => (task.value && task.value.data && task.value.data.ledgerRecords) || [])
const filteredLedgerPool = computed(() => {
  const kw = manualSearch.value.trim().toLowerCase()
  if (!kw) return ledgerPool.value
  return ledgerPool.value.filter((l) => [l.owner, l.contractName, l.subProjectName, l.fileName]
    .filter(Boolean).some((s) => String(s).toLowerCase().includes(kw)))
})
const ledgerFilesLabel = computed(() => {
  const m = (task.value && task.value.data && task.value.data.files && task.value.data.files.ledger) || {}
  const names = Object.values(m).map((x) => x.name)
  return names.length ? names.join('、') : '—'
})

function fmtIso(s) {
  if (!s) return ''
  return String(s).replace('T', ' ').replace(/\.\d+Z?$/, '').replace(/Z$/, '').slice(0, 19)
}
function fmtAmount(v) {
  if (v === null || v === undefined || v === '') return ''
  const n = Number(v)
  if (!Number.isFinite(n)) return String(v)
  return n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}
function fmtConf(v) {
  const n = Number(v) || 0
  return n.toFixed(1)
}
function ledgerOf(row) {
  return row.ledgerRecord || {}
}

function resetImport() {
  bankFileList.value = []
  bankFile.value = null
  ledgerFileList.value = []
  ledgerFiles.value = []
  bankRange.value = []
}
function onBankChange(f, fileList) {
  bankFileList.value = fileList
  bankFile.value = f.raw || null
}
function onBankRemove(f, fileList) {
  bankFileList.value = fileList
  bankFile.value = null
}
function onLedgerChange(f, fileList) {
  ledgerFileList.value = fileList
  ledgerFiles.value = fileList.map((x) => x.raw).filter(Boolean)
}
function onLedgerRemove(f, fileList) {
  ledgerFileList.value = fileList
  ledgerFiles.value = fileList.map((x) => x.raw).filter(Boolean)
}

async function startMatch() {
  if (!ledgerFiles.value.length) { ElMessage.warning('请至少添加一份部门台账'); return }
  if (bankMode.value === 'file' && !bankFile.value) { ElMessage.warning('请选择银行对账单文件'); return }
  if (bankMode.value === 'library' && (!bankRange.value || bankRange.value.length !== 2)) { ElMessage.warning('请选择对账单库的时间范围'); return }
  submitting.value = true
  try {
    const fd = new FormData()
    if (bankMode.value === 'file') {
      fd.append('bankFile', bankFile.value)
    } else {
      fd.append('bankStart', bankRange.value[0])
      fd.append('bankEnd', bankRange.value[1])
    }
    for (const f of ledgerFiles.value) fd.append('ledgerFiles', f)
    const res = await uploadRequest('/payment-match/tasks', fd)
    task.value = res.task
    mode.value = 'result'
    activeTab.value = counts.value.pending ? 'pending' : (counts.value.unmatched ? 'unmatched' : 'matched')
    ElMessage.success(`匹配完成：已匹配 ${counts.value.matched}，待确认 ${counts.value.pending}，未匹配 ${counts.value.unmatched}`)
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

async function reloadTask() {
  if (!task.value) return
  try {
    const res = await apiRequest(`/payment-match/tasks/${task.value.id}`)
    task.value = res.task
  } catch (e) { /* ignore */ }
}

async function saveResults() {
  if (!task.value) return false
  saving.value = true
  try {
    const res = await apiRequest(`/payment-match/tasks/${task.value.id}/results`, {
      method: 'PUT',
      body: { results: task.value.data.results }
    })
    task.value = res.task
    return true
  } catch (e) {
    ElMessage.error(e.message)
    await reloadTask()
    return false
  } finally {
    saving.value = false
  }
}

async function onToggleConfirm(row) {
  const ok = await saveResults()
  if (ok) ElMessage.success(row.isConfirmed ? '已确认，可回写台账' : '已取消确认')
}
async function confirmPending(row) {
  row.isConfirmed = true
  row.isIgnored = false
  const ok = await saveResults()
  if (ok) ElMessage.success('已确认匹配')
}
async function ignorePending(row) {
  row.isIgnored = true
  row.isConfirmed = false
  const ok = await saveResults()
  if (ok) ElMessage.success('已忽略此项')
}

function openManual(row) {
  manualRow.value = row
  manualSearch.value = ''
  manualSelected.value = null
  manualVisible.value = true
}
async function confirmManual() {
  if (!manualRow.value || !manualSelected.value) return
  manualSaving.value = true
  try {
    const row = manualRow.value
    row.ledgerRecord = { ...manualSelected.value }
    row.status = 'matched'
    row.confidence = 100
    row.matchReason = '手动关联'
    row.isConfirmed = true
    row.isIgnored = false
    manualVisible.value = false
    const ok = await saveResults()
    if (ok) {
      ElMessage.success('手动关联成功')
      activeTab.value = 'matched'
    }
  } finally {
    manualSaving.value = false
  }
}

async function exportReport() {
  if (!task.value) return
  exporting.value = true
  try {
    const d = new Date()
    const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
    const filename = await downloadFile(`/payment-match/tasks/${task.value.id}/report`, { fallbackName: `匹配报告_${ymd}.xlsx` })
    ElMessage.success(`已导出：${filename}`)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    exporting.value = false
  }
}

async function doWriteback() {
  if (!task.value) return
  const updatable = results.value.filter((r) => r.isConfirmed && ['matched', 'pending'].includes(r.status) && r.ledgerRecord && r.bankRecord && r.bankRecord.transactionTime)
  if (!updatable.length) { ElMessage.warning('没有可回写的已确认记录（请先勾选确认匹配结果）'); return }
  const files = new Set(updatable.map((r) => ledgerOf(r).fileName))
  try {
    await ElMessageBox.confirm(
      `将回写 ${updatable.length} 条已确认记录的到账时间到 ${files.size} 份台账，并在银行对账单中标记已匹配记录。结果以 ZIP 压缩包下载（不修改原上传文件）。`,
      '更新台账',
      { type: 'info', confirmButtonText: '下载回写结果', cancelButtonText: '取消' }
    )
  } catch { return }
  writingBack.value = true
  try {
    const d = new Date()
    const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
    const filename = await downloadFile(`/payment-match/tasks/${task.value.id}/writeback`, { method: 'POST', fallbackName: `回款关联回写_${ymd}.zip` })
    ElMessage.success(`已生成回写压缩包：${filename}`)
  } catch (e) {
    ElMessage.error(e.message)
  } finally {
    writingBack.value = false
  }
}

async function loadHistory() {
  historyLoading.value = true
  try {
    const res = await apiRequest('/payment-match/tasks')
    historyList.value = res.tasks || []
  } catch (e) { ElMessage.error(e.message) } finally { historyLoading.value = false }
}
function openHistory() {
  historyVisible.value = true
  loadHistory()
}
async function openHistoryTask(t) {
  try {
    const res = await apiRequest(`/payment-match/tasks/${t.id}`)
    task.value = res.task
    mode.value = 'result'
    activeTab.value = counts.value.pending ? 'pending' : (counts.value.unmatched ? 'unmatched' : 'matched')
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
    await apiRequest(`/payment-match/tasks/${t.id}`, { method: 'DELETE' })
    ElMessage.success('已删除')
    if (task.value && task.value.id === t.id) backToImport()
    loadHistory()
  } catch (e) { ElMessage.error(e.message) }
}

onMounted(() => {})
</script>
