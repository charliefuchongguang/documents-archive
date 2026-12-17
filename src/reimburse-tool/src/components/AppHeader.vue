<template>
  <div class="app-header">
    <div class="header-left">
      <span class="app-logo">📋</span>
      <h1 class="app-title">差旅费报销</h1>
    </div>
    <div class="header-right">
      <span class="user-name">
        {{ authStore.user?.nickname || authStore.user?.name || '' }}
        <el-tag v-if="authStore.user?.department" size="small" type="info" effect="plain">{{ authStore.user.department }}</el-tag>
      </span>
      <el-button size="small" plain @click="backToArchive">返回归档系统</el-button>
      <el-button circle plain size="small" title="个人设置" @click="$emit('open-settings')">
        <el-icon><Setting /></el-icon>
      </el-button>
    </div>
  </div>
</template>

<script setup>
import { Setting } from '@element-plus/icons-vue'

defineEmits(['open-settings'])

function backToArchive() {
  try {
    if (window.top) window.top.location.href = '/#/projects'
    else window.location.href = '/#/projects'
  } catch {
    window.location.href = '/#/projects'
  }
}
</script>

<style scoped>
.app-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 48px;
  padding: 0 20px;
  background-color: #fff;
  border-bottom: 1px solid #e4e7ed;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.06);
  flex-shrink: 0;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.app-logo {
  font-size: 20px;
}

.app-title {
  font-size: 16px;
  font-weight: 600;
  color: #303133;
  margin: 0;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.user-name {
  font-size: 13px;
  color: #606266;
  display: flex;
  align-items: center;
  gap: 6px;
}
</style>