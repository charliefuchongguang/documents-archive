<template>
  <div>
    <!-- 统计 -->
    <div class="ft-stats">
      <div class="ft-stat"><div class="label">对账单记录总数</div><div class="value">{{ stats.totalRecords }}</div></div>
      <div class="ft-stat"><div class="label">覆盖月份数</div><div class="value">{{ stats.monthCount }}</div></div>
      <div class="ft-stat"><div class="label">最早交易时间</div><div class="value" style="font-size:15px;padding-top:4px;">{{ fmtIso(stats.earliestTime) || '—' }}</div></div>
      <div class="ft-stat"><div class="label">最晚交易时间</div><div class="value" style="font-size:15px;padding-top:4px;">{{ fmtIso(stats.latestTime) || '—' }}</div></div>
      <div class="ft-stat"><div class="label">时间解析失败</div><div class="value" :class="stats.unparsedCount ? 'is-warning' : ''">{{ stats.unparsedCount }}</div></div>
    </div>

    <!-- 导入 -->
    <div class="ft-card">
      <div class="ft-card-title">
        <span>导入银行对账单</span>
        <span class="ft-hint">自动识别标准 13 列表头（兼容 .xlsx / .xls），按交易时间归月、去重入库并归档源文件</span>
      </div>
      <el-upload
        :auto-upload="false"
        :file-list="uploadFiles"
        :on-change="onUploadChange"
        :on-remove="onUploadRemove"
        multiple
        accept=".xlsx,.xls"
        drag
        :limit="30"
      >
        <div style="padding: 6px 0; color: var(--brand-text-secondary);">
          将银行对账单拖到此处，或 <span class="ft-link">点击选择文件</span>（可多选）
        </div>
      </el-upload>
      <div class="ft-row" style="margin-top: 12px;">
        <el-button :disabled="!uploadFiles.length || importing" :loading="importing" @click="doRun(false)">开始导入</el-button>
        <el-button :disabled="!uploadFiles.length || importing" :loading="importing" @click="doRun(true)">试运行（不写库）</el-button>
        <span class="ft-hint">重复导入同一文件不会产生重复记录</span>
      </div>

      <div v-if="reports.length" style="margin-top: 14px;">
        <div style="font-weight: 600; margin-bottom: 8px;">{{ lastRunDry ? '试运行结果' : '导入结果' }}</div>
        <el-table :data="reports" size="small" border>
          <el-table-column label="结果" width="90">
            <template #default="{ row }">
              <el-tag v-if="row.status === 'success'" type="success" size="small">成功</el-tag>
              <el-tag v-else-if="row.status === 'dry_run'" type="info" size="small">试运行</el-tag>
              <el-tag v-else-if="row.status === 'failed'" type="danger" size="small">失败</el-tag>
              <el-tag v-else type="warning" size="small">{{ row.status }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="sourceName" label="文件" min-width="180" show-overflow-tooltip />
          <el-table-column prop="totalRows" label="数据行数" width="84" align="right" />
          <el-table-column prop="inserted" label="新增" width="76" align="right" />
          <el-table-column prop="skippedDuplicate" label="重复跳过" width="86" align="right" />
          <el-table-column prop="timeParseFailed" label="时间失败" width="86" align="right" />
          <el-table-column prop="earliestTransactionDate" label="最早交易日" width="110" />
          <el-table-column label="错误信息" min-width="220">
            <template #default="{ row }">
              <span v-if="row.error" class="ft-tag-danger">{{ row.error }}</span>
              <span v-else-if="row.warnings && row.warnings.length" class="ft-tag-warning">{{ row.warnings.join('；') }}</span>
              <span v-else class="ft-hint">—</span>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </div>

    <!-- 月份分布 -->
    <div class="ft-card">
      <div class="ft-card-title"><span>月份分布</span><span class="ft-hint">删除某月会同时移除该月全部流水（含导入批次记录）</span></div>
      <el-table v-if="stats.months.length" :data="stats.months" size="small" max-height="260" border>
        <el-table-column label="月份" width="130">
          <template #default="{ row }">{{ row.monthKey === 'UNPARSED' ? '时间未解析' : row.monthKey }}</template>
        </el-table-column>
        <el-table-column prop="count" label="记录数" width="90" align="right" />
        <el-table-column label="最早交易时间" min-width="160"><template #default="{ row }">{{ fmtIso(row.minTime) || '—' }}</template></el-table-column>
        <el-table-column label="最晚交易时间" min-width="160"><template #default="{ row }">{{ fmtIso(row.maxTime) || '—' }}</template></el-table-column>
        <el-table-column label="最近导入" min-width="160"><template #default="{ row }">{{ fmtIso(row.lastImported) || '—' }}</template></el-table-column>
        <el-table-column label="操作" width="90">
          <template #default="{ row }">
            <el-button link type="danger" size="small" @click="removeMonth(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
      <div v-else class="ft-empty">对账单库为空，请先导入银行对账单</div>
    </div>

    <!-- 导入批次 -->
    <div class="ft-card">
      <div class="ft-card-title"><span>导入批次</span><span class="ft-hint">每条记录含来源文件与原始行号，可追溯到原 Excel</span></div>
      <el-table v-if="batches.length" :data="batches" size="small" max-height="240" border>
        <el-table-column prop="id" label="批次" width="70" />
        <el-table-column prop="sourceName" label="来源文件" min-width="200" show-overflow-tooltip />
        <el-table-column label="导入时间" min-width="160"><template #default="{ row }">{{ fmtIso(row.importedAt) }}</template></el-table-column>
        <el-table-column prop="totalRows" label="总行数" width="80" align="right" />
        <el-table-column prop="inserted" label="新增" width="70" align="right" />
        <el-table-column prop="skippedDuplicate" label="重复" width="70" align="right" />
        <el-table-column prop="timeParseFailed" label="时间失败" width="86" align="right" />
        <el-table-column label="操作" width="90">
          <template #default="{ row }">
            <el-button link type="danger" size="small" @click="removeBatch(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
      <div v-else class="ft-empty">暂无导入批次</div>
    </div>

    <!-- 流水查询 -->
    <div class="ft-card">
      <div class="ft-card-title"><span>流水查询</span></div>
      <div class="ft-row" style="margin-bottom: 12px;">
        <el-select v-model="filters.monthKey" clearable placeholder="月份" style="width: 140px;">
          <el-option v-for="m in stats.months" :key="m.monthKey" :value="m.monthKey" :label="m.monthKey === 'UNPARSED' ? '时间未解析' : m.monthKey" />
        </el-select>
        <el-select v-model="filters.debitCredit" clearable placeholder="借贷标志" style="width: 110px;">
          <el-option value="贷" label="贷" />
          <el-option value="借" label="借" />
        </el-select>
        <el-date-picker
          v-model="filters.dateRange"
          type="daterange"
          value-format="YYYY-MM-DD"
          start-placeholder="开始日期"
          end-placeholder="结束日期"
          style="width: 260px;"
        />
        <el-input v-model="filters.keyword" clearable placeholder="对方单位 / 摘要 / 附言 / 凭证号" style="width: 240px;" @keyup.enter="searchRecords" />
        <el-button @click="searchRecords">查询</el-button>
        <el-button @click="resetFilters">重置</el-button>
      </div>
      <el-table v-loading="loadingRecords" :data="records" size="small" border style="width: 100%;">
        <el-table-column label="交易时间" width="150">
          <template #default="{ row }">{{ fmtIso(row.transactionTime) || '解析失败' }}</template>
        </el-table-column>
        <el-table-column prop="debitCredit" label="借贷" width="56" />
        <el-table-column label="转出金额" width="110" align="right">
          <template #default="{ row }"><span class="ft-amount-right">{{ fmtAmt(row.amountOut) }}</span></template>
        </el-table-column>
        <el-table-column label="转入金额" width="110" align="right">
          <template #default="{ row }"><span class="ft-amount-right">{{ fmtAmt(row.amountIn) }}</span></template>
        </el-table-column>
        <el-table-column prop="counterparty" label="对方单位" min-width="150" show-overflow-tooltip />
        <el-table-column prop="abstract" label="摘要" min-width="130" show-overflow-tooltip />
        <el-table-column prop="remarks" label="附言" min-width="130" show-overflow-tooltip />
        <el-table-column prop="voucherNo" label="凭证号" width="80" show-overflow-tooltip />
        <el-table-column label="来源" width="150" show-overflow-tooltip>
          <template #default="{ row }">{{ baseName(row.sourceFile) }} 第{{ row.sourceRow }}行</template>
        </el-table-column>
      </el-table>
      <div style="display:flex; justify-content:flex-end; margin-top: 12px;">
        <el-pagination
          v-model:current-page="page"
          v-model:page-size="pageSize"
          :page-sizes="[20, 50, 100, 200]"
          :total="total"
          layout="total, sizes, prev, pager, next"
          @current-change="loadRecords"
          @size-change="onSizeChange"
        />
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, onMounted, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { apiRequest, uploadRequest } from '../services/api'

const stats = ref({ totalRecords: 0, monthCount: 0, earliestTime: null, latestTime: null, unparsedCount: 0, months: [] })
const batches = ref([])
const uploadFiles = ref([])
const importing = ref(false)
const reports = ref([])
const lastRunDry = ref(false)

const records = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const loadingRecords = ref(false)
const filters = reactive({ monthKey: '', debitCredit: '', dateRange: [], keyword: '' })

function fmtIso(s) {
  if (!s) return ''
  return String(s).replace('T', ' ').replace(/\.\d+Z?$/, '').replace(/Z$/, '').slice(0, 19)
}
function fmtAmt(v) {
  if (v === null || v === undefined || v === '') return ''
  const n = Number(v)
  if (!Number.isFinite(n)) return String(v)
  return n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}
function baseName(p) {
  return String(p || '').split('/').pop()
}

async function loadStats() {
  try {
    const res = await apiRequest('/statements/statistics')
    stats.value = res.statistics || stats.value
  } catch (e) { ElMessage.error(e.message) }
}
async function loadBatches() {
  try {
    const res = await apiRequest('/statements/batches')
    batches.value = res.batches || []
  } catch (e) { ElMessage.error(e.message) }
}
async function loadRecords() {
  loadingRecords.value = true
  try {
    const params = new URLSearchParams()
    params.set('page', page.value)
    params.set('pageSize', pageSize.value)
    if (filters.monthKey) params.set('monthKey', filters.monthKey)
    if (filters.debitCredit) params.set('debitCredit', filters.debitCredit)
    if (filters.keyword) params.set('keyword', filters.keyword.trim())
    if (filters.dateRange && filters.dateRange.length === 2) {
      params.set('start', filters.dateRange[0])
      params.set('end', filters.dateRange[1])
    }
    const res = await apiRequest('/statements?' + params.toString())
    records.value = res.records || []
    total.value = res.total || 0
  } catch (e) { ElMessage.error(e.message) } finally { loadingRecords.value = false }
}

function onUploadChange(file, fileList) { uploadFiles.value = fileList }
function onUploadRemove(file, fileList) { uploadFiles.value = fileList }

async function doRun(dry) {
  const files = uploadFiles.value.map((f) => f.raw).filter(Boolean)
  if (!files.length) return
  importing.value = true
  try {
    const fd = new FormData()
    for (const f of files) fd.append('files', f)
    const res = await uploadRequest(dry ? '/statements/dry-run' : '/statements/import', fd)
    reports.value = res.reports || []
    lastRunDry.value = dry
    const ok = reports.value.filter((r) => r.status === 'success' || r.status === 'dry_run').length
    const failed = reports.value.length - ok
    if (dry) ElMessage.success(`试运行完成：${reports.value.length} 个文件（可导入 ${ok} 个${failed ? `，失败 ${failed} 个` : ''}）`)
    else {
      const inserted = reports.value.reduce((s, r) => s + (r.inserted || 0), 0)
      const dup = reports.value.reduce((s, r) => s + (r.skippedDuplicate || 0), 0)
      ElMessage.success(`导入完成：新增 ${inserted} 条，重复跳过 ${dup} 条${failed ? `，失败 ${failed} 个文件` : ''}`)
    }
    uploadFiles.value = []
    await Promise.all([loadStats(), loadBatches(), loadRecords()])
  } catch (e) {
    ElMessage.error(e.message)
  } finally { importing.value = false }
}

async function removeMonth(row) {
  try {
    await ElMessageBox.confirm(`确认删除「${row.monthKey === 'UNPARSED' ? '时间未解析' : row.monthKey}」的 ${row.count} 条记录？该操作不可恢复。`, '删除月份', { type: 'warning' })
  } catch { return }
  try {
    const res = await apiRequest(`/statements/months/${encodeURIComponent(row.monthKey)}`, { method: 'DELETE' })
    ElMessage.success(`已删除 ${res.deleted} 条记录`)
    await Promise.all([loadStats(), loadBatches(), loadRecords()])
  } catch (e) { ElMessage.error(e.message) }
}

async function removeBatch(row) {
  try {
    await ElMessageBox.confirm(`确认删除批次 #${row.id}（${row.sourceName}，新增 ${row.inserted} 条）及其全部记录？`, '删除批次', { type: 'warning' })
  } catch { return }
  try {
    const res = await apiRequest(`/statements/batches/${row.id}`, { method: 'DELETE' })
    ElMessage.success(`已删除 ${res.deleted} 条记录`)
    await Promise.all([loadStats(), loadBatches(), loadRecords()])
  } catch (e) { ElMessage.error(e.message) }
}

function searchRecords() { page.value = 1; loadRecords() }
function resetFilters() {
  filters.monthKey = ''
  filters.debitCredit = ''
  filters.dateRange = []
  filters.keyword = ''
  page.value = 1
  loadRecords()
}
function onSizeChange() { page.value = 1; loadRecords() }

onMounted(() => {
  loadStats(); loadBatches(); loadRecords()
})
</script>
