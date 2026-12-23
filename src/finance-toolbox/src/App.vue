<template>
  <div class="ft-layout">
    <div v-if="loading" class="ft-empty" style="flex:1;">正在加载用户信息...</div>

    <div v-else-if="forbidden" class="ft-empty" style="flex:1;">
      <div style="max-width:420px;margin:80px auto;background:#fff;border:1px solid var(--brand-border);border-radius:8px;padding:28px;">
        <h2 style="margin:0 0 10px;font-size:16px;">仅财务人员可使用财务工具箱</h2>
        <p class="ft-hint">当前账号没有财务工具箱访问权限。如需使用，请联系管理员为账号分配「财务」角色。</p>
      </div>
    </div>

    <div v-else-if="!user" class="ft-empty" style="flex:1;">
      <div style="max-width:420px;margin:80px auto;background:#fff;border:1px solid var(--brand-border);border-radius:8px;padding:28px;">
        <h2 style="margin:0 0 10px;font-size:16px;">请先登录档案归档系统</h2>
        <p class="ft-hint">财务工具箱复用归档系统登录态，请先在归档系统登录后再进入。</p>
      </div>
    </div>

    <template v-else>
      <aside class="ft-side">
        <div class="ft-side-title"><span class="mark">财</span>财务工具箱</div>
        <div
          v-for="item in navItems"
          :key="item.key"
          class="ft-nav-item"
          :class="{ 'is-active': active === item.key }"
          @click="active = item.key"
        >
          <span>{{ item.label }}</span>
        </div>
        <div class="ft-side-foot">
          <div>{{ user.name || user.username }}</div>
          <div style="margin-top:2px;">{{ user.isAdmin ? '系统管理员' : '财务人员' }}</div>
        </div>
      </aside>
      <div class="ft-main">
        <div class="ft-header">
          <div>
            <span class="ft-header-title">{{ currentNav.label }}</span>
            <span class="ft-header-sub">{{ currentNav.sub }}</span>
          </div>
          <span class="ft-hint">数据仅财务人员可见</span>
        </div>
        <div class="ft-body">
          <StatementCenter v-if="active === 'statement'" />
          <DepositQuery v-else-if="active === 'deposit'" @go-statement="active = 'statement'" />
          <PaymentMatch v-else-if="active === 'payment'" />
          <Reconcile v-else-if="active === 'reconcile'" />
        </div>
      </div>
    </template>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { apiRequest, ApiError } from './services/api'
import StatementCenter from './views/StatementCenter.vue'
import DepositQuery from './views/DepositQuery.vue'
import PaymentMatch from './views/PaymentMatch.vue'
import Reconcile from './views/Reconcile.vue'

const navItems = [
  { key: 'statement', label: '对账单中心', sub: '银行对账单导入、去重入库与流水查询' },
  { key: 'deposit', label: '保证金查询', sub: '按项目筛选保证金转入记录并生成保证金查询单' },
  { key: 'payment', label: '回款关联', sub: '银行回款记录匹配部门台账并回写台账到账时间' },
  { key: 'reconcile', label: '银行回单核对', sub: '银行回单与用友记录打分匹配并导出核对结果' }
]

const active = ref('statement')
const loading = ref(true)
const forbidden = ref(false)
const user = ref(null)

const currentNav = computed(() => navItems.find((n) => n.key === active.value) || navItems[0])

onMounted(async () => {
  // 支持通过 #deposit / #payment / #reconcile 直接定位模块
  const hash = (window.location.hash || '').replace(/^#\/?/, '')
  if (['statement', 'deposit', 'payment', 'reconcile'].includes(hash)) active.value = hash
  try {
    const res = await apiRequest('/me')
    user.value = res.user
  } catch (e) {
    if (e instanceof ApiError && (e.status === 403 || e.status === 401)) {
      forbidden.value = e.status === 403
      user.value = null
    }
  } finally {
    loading.value = false
  }
})
</script>
