<template>
  <el-dialog
    :model-value="visible"
    title="⚙️ 个人设置"
    width="460px"
    @update:model-value="$emit('update:visible', $event)"
    :close-on-click-modal="false"
  >
    <div class="section-title">📌 报销单抬头信息</div>
    <el-form label-position="top" class="settings-form">
      <el-form-item label="部门">
        <el-input v-model="localProfile.department" placeholder="请输入部门名称" />
      </el-form-item>
      <el-form-item label="出差人">
        <el-input v-model="localProfile.reimburser" placeholder="请输入出差人姓名" />
      </el-form-item>
    </el-form>
    <div class="tip-text">
      💡 出差人与部门默认取自归档系统账号，修改后仅保存在本机浏览器，用于报销单抬头与文件命名。
    </div>
    <div class="save-row">
      <el-button @click="$emit('update:visible', false)">取消</el-button>
      <el-button size="small" type="primary" @click="saveSettings">保存</el-button>
    </div>
  </el-dialog>
</template>

<script setup>
import { reactive, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { useSettingsStore } from '@/stores/settings'

const props = defineProps({
  visible: Boolean
})
const emit = defineEmits(['update:visible'])

const settingsStore = useSettingsStore()

const localProfile = reactive({ department: '', reimburser: '' })

watch(
  () => props.visible,
  (val) => {
    if (!val) return
    localProfile.department = settingsStore.profile.department || ''
    localProfile.reimburser = settingsStore.profile.reimburser || ''
  }
)

function saveSettings() {
  if (localProfile.department !== settingsStore.profile.department) {
    settingsStore.updateProfile('department', localProfile.department)
  }
  if (localProfile.reimburser !== settingsStore.profile.reimburser) {
    settingsStore.updateProfile('reimburser', localProfile.reimburser)
  }
  ElMessage.success('设置已保存')
  emit('update:visible', false)
}
</script>

<style scoped>
.section-title {
  font-size: 14px;
  font-weight: 600;
  color: #1f2329;
  margin-bottom: 12px;
}

.settings-form {
  margin-bottom: 8px;
}

.settings-form :deep(.el-form-item) {
  margin-bottom: 16px;
}

.settings-form :deep(.el-input) {
  width: 100%;
}

.tip-text {
  font-size: 12px;
  color: #666e7a;
  line-height: 1.6;
  padding: 8px 0;
  border-top: 1px solid #e7e9ee;
  margin-bottom: 12px;
}

.save-row {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>