<template>
  <div class="app-container">
    <!-- 加载中 -->
    <div v-if="!authStore.initialized" class="auth-gate">
      <p>正在加载用户信息...</p>
    </div>

    <!-- 未登录归档系统 -->
    <div v-else-if="!authStore.isAuthenticated" class="auth-gate">
      <div class="auth-gate-card">
        <h2>请先登录档案归档系统</h2>
        <p>差旅费报销工具已并入归档系统，请先在归档系统登录后再进入本工具。</p>
        <el-button type="primary" @click="goArchive">前往归档系统</el-button>
      </div>
    </div>

    <template v-else>
      <!-- 浏览器不兼容全屏提示 -->
      <div v-if="!isSupported" class="unsupported-overlay">
        <div class="unsupported-card">
          <div class="unsupported-icon">⚠️</div>
          <h2>当前浏览器不支持文件系统访问</h2>
          <p>请使用 Chrome 或 Edge 浏览器（版本 ≥ 120），并确保通过 HTTPS 地址访问（如 https://dangan.bjzcc.cn:60443）。</p>
          <p>当前页面安全上下文：{{ isSecureContext ? '是' : '否（HTTP 页面，浏览器不开放本地目录读写 API）' }}</p>
        </div>
      </div>

      <template v-else>
        <!-- 兼容模式提示 -->
        <div v-if="compatMode" class="compat-banner">
          当前页面为 HTTP 非安全环境（如测试环境），浏览器未开放本地目录读写接口（Edge / Chrome 仅在 HTTPS 或 localhost 下提供）。已启用兼容模式：发票通过浏览器「选择文件夹」只读读取，生成结果打包为 ZIP 下载到浏览器下载目录。
        </div>

        <!-- Tab 切换（外层顶栏已显示页名，不再重复标题栏；右侧保留返回与报销设置入口） -->
        <div class="app-tabs-wrap">
          <div class="app-tab-actions">
            <el-button size="small" text @click="backToArchive">← 返回归档系统</el-button>
            <el-button size="small" plain @click="settingsVisible = true">报销设置</el-button>
          </div>
          <el-tabs v-model="activeTab" class="app-tabs">
          <el-tab-pane label="报销流程" name="flow">
            <!-- 步骤条 -->
            <div class="steps-wrapper">
              <el-steps :active="currentStep" finish-status="success" align-center>
                <el-step title="选择文件夹" />
                <el-step title="识别审查" />
                <el-step title="填写信息" />
                <el-step title="归档生成" />
              </el-steps>
            </div>

            <!-- 主内容区 -->
            <el-main class="app-main">
              <Step1SelectFolder v-if="currentStep === 0" />
              <Step2ReviewInvoices v-else-if="currentStep === 1" ref="step2Ref" @go-prev="prevStep" />
              <Step3FillInfo v-else-if="currentStep === 2" ref="step3Ref" />
              <Step4Generate v-else-if="currentStep === 3" />
            </el-main>

            <!-- 底部导航按钮 -->
            <el-footer class="app-footer">
              <div class="footer-buttons">
                <el-button
                  :disabled="currentStep === 0 || sessionStore.busy"
                  @click="prevStep"
                >
                  上一步
                </el-button>
                <el-button
                  type="primary"
                  :disabled="currentStep === 3 || sessionStore.busy"
                  @click="nextStep"
                >
                  下一步
                </el-button>
              </div>
            </el-footer>
          </el-tab-pane>

          <el-tab-pane label="任务记录" name="history">
            <TaskHistory />
          </el-tab-pane>

          <el-tab-pane label="出差日历" name="calendar">
              <TripCalendar />
            </el-tab-pane>
          </el-tabs>
        </div>

        <!-- 设置弹窗 -->
        <SettingsDialog v-model:visible="settingsVisible" />
      </template>
    </template>
  </div>
</template>

<script setup>
import { ref, onMounted, watch, shallowRef } from 'vue'
import { ElMessageBox } from 'element-plus'
import { useAuthStore } from './stores/auth'
import { useHistoryStore } from './stores/history'
import { useProjectsStore } from './stores/projects'
import { useSessionStore } from './stores/session'
import SettingsDialog from './components/SettingsDialog.vue'
import Step1SelectFolder from './views/Step1SelectFolder.vue'
import Step2ReviewInvoices from './views/Step2ReviewInvoices.vue'
import Step3FillInfo from './views/Step3FillInfo.vue'
import Step4Generate from './views/Step4Generate.vue'
import TaskHistory from './views/TaskHistory.vue'
import TripCalendar from './views/TripCalendar.vue'

const authStore = useAuthStore()
const historyStore = useHistoryStore()
const projectsStore = useProjectsStore()
const sessionStore = useSessionStore()

const activeTab = ref('flow')
const currentStep = ref(0)
const settingsVisible = ref(false)
const isSupported = ref(true)
const compatMode = ref(false)
const isSecureContext = window.isSecureContext
const step2Ref = shallowRef(null)
const step3Ref = shallowRef(null)

function goArchive() {
  window.top.location.href = '/#/projects'
}

function backToArchive() {
  try {
    if (window.top) window.top.location.href = '/#/projects'
    else window.location.href = '/#/projects'
  } catch {
    window.location.href = '/#/projects'
  }
}

onMounted(async () => {
  // 能力检测：无 showDirectoryPicker 时，若支持 webkitdirectory 则进入兼容模式
  const hasFsa = typeof window.showDirectoryPicker === 'function'
  const canPickFolderDir = 'webkitdirectory' in document.createElement('input')
  if (!hasFsa) {
    if (canPickFolderDir) {
      compatMode.value = true
    } else {
      isSupported.value = false
    }
  }

  // 校验归档登录态并加载用户信息
  await authStore.restore()
  if (authStore.isAuthenticated) {
    historyStore.loadTasks()
    projectsStore.load()
  }
})

// 登录态变化时同步任务记录
watch(
  () => authStore.isAuthenticated,
  (val) => {
    if (val) {
      historyStore.loadTasks()
      projectsStore.load()
    } else {
      historyStore.reset()
      projectsStore.reset()
    }
  }
)

const prevStep = () => {
  if (currentStep.value > 0) {
    currentStep.value--
  }
}

const nextStep = async () => {
  if (currentStep.value < 3) {
    // 从 Step 2 离开时检查是否有未解决问题
    if (currentStep.value === 1 && step2Ref.value) {
      if (step2Ref.value.hasUnresolvedIssues()) {
        const count = step2Ref.value.getUnresolvedCount()
        try {
          await ElMessageBox.confirm(
            `仍有 ${count} 个问题未解决，是否继续？`,
            '提示',
            {
              confirmButtonText: '继续',
              cancelButtonText: '返回检查',
              type: 'warning'
            }
          )
        } catch {
          return // 用户选择返回检查
        }
      }
    }

    // 从 Step 3 离开时验证表单
    if (currentStep.value === 2 && step3Ref.value) {
      const valid = await step3Ref.value.validate()
      if (!valid) return
    }
    currentStep.value++
  }
}
</script>

<style>
* {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
}

html, body, #app {
  height: 100%;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
}

.app-container {
  display: flex;
  flex-direction: column;
  height: 100vh;
}

/* Tab 切换栏（右侧叠放返回 / 报销设置入口，替代原内层标题栏） */
.app-tabs-wrap {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.app-tab-actions {
  position: absolute;
  top: 0;
  right: 20px;
  height: 40px;
  display: flex;
  align-items: center;
  gap: 8px;
  z-index: 5;
}

.app-tab-actions .el-button + .el-button {
  margin-left: 0;
}

.app-tabs {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.app-tabs > .el-tabs__header {
  margin: 0;
  padding: 0 20px;
  background: var(--brand-card);
  border-bottom: 1px solid var(--brand-border);
  flex-shrink: 0;
}

.app-tabs > .el-tabs__content {
  flex: 1;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.app-tabs .el-tab-pane {
  flex: 1;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  height: 100%;
}

.steps-wrapper {
  padding: 18px 40px 14px;
  background-color: var(--brand-bg);
  border-bottom: 1px solid var(--brand-border);
  flex-shrink: 0;
}

.app-main {
  flex: 1;
  overflow-y: auto;
  padding: 20px;
  background-color: var(--brand-card);
}

.app-footer {
  display: flex;
  align-items: center;
  justify-content: center;
  border-top: 1px solid var(--brand-border);
  background-color: var(--brand-card);
  height: 60px !important;
  flex-shrink: 0;
}

.footer-buttons {
  display: flex;
  gap: 12px;
}

/* 兼容模式提示条 */
.compat-banner {
  flex-shrink: 0;
  padding: 6px 16px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--status-pending);
  background: var(--status-pending-bg);
  border-bottom: 1px solid #f3e2c4;
}

/* 登录态校验占位 */
.auth-gate {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: var(--brand-bg);
}

.auth-gate-card {
  text-align: center;
  padding: 36px 44px;
  background: var(--brand-card);
  border: 1px solid var(--brand-border);
  border-radius: var(--radius-card);
  box-shadow: var(--shadow-card);
}

.auth-gate-card h2 {
  font-size: 18px;
  color: var(--brand-text);
  margin-bottom: 10px;
}

.auth-gate-card p {
  font-size: 13px;
  color: var(--brand-text-muted);
  margin-bottom: 18px;
}

/* 浏览器不兼容全屏提示 */
.unsupported-overlay {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background-color: var(--brand-bg);
  z-index: 9999;
}

.unsupported-card {
  text-align: center;
  padding: 48px;
  background: var(--brand-card);
  border: 1px solid var(--brand-border);
  border-radius: var(--radius-card);
  box-shadow: var(--shadow-card);
  max-width: 480px;
}

.unsupported-icon {
  font-size: 48px;
  margin-bottom: 16px;
}

.unsupported-card h2 {
  font-size: 20px;
  color: var(--brand-text);
  margin-bottom: 12px;
}

.unsupported-card p {
  font-size: 14px;
  color: var(--brand-text-secondary);
  line-height: 1.6;
}
</style>