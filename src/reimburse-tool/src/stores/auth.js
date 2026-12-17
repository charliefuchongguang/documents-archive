import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { apiRequest } from '@/services/api'
import { useSettingsStore } from './settings'

/**
 * 认证桥接：复用归档系统登录态（archive-helper-token），不再维护独立账号体系
 */
export const useAuthStore = defineStore('auth', () => {
  const user = ref(null)
  const initialized = ref(false)
  const tokenPresent = ref(!!localStorage.getItem('archive-helper-token'))

  const isAuthenticated = computed(() => !!user.value)
  const isAdmin = computed(() => user.value?.role === 'admin')
  const mustChangePassword = computed(() => false)

  /**
   * 应用启动：校验归档 token 并加载当前用户
   */
  async function restore() {
    tokenPresent.value = !!localStorage.getItem('archive-helper-token')
    if (!tokenPresent.value) {
      user.value = null
      initialized.value = true
      return
    }
    try {
      const res = await apiRequest('/me')
      user.value = res.user
      const settingsStore = useSettingsStore()
      settingsStore.syncFromAuth()
    } catch {
      user.value = null
    } finally {
      initialized.value = true
    }
  }

  /**
   * 修改个人展示信息（出差人/部门）只保存在本地
   */
  async function updateProfile(patch) {
    if (!user.value) return user.value
    user.value = { ...user.value, ...patch }
    const settingsStore = useSettingsStore()
    settingsStore.syncFromAuth()
    return user.value
  }

  function logout() {
    // 返回归档系统（登录态由归档系统管理）
    try {
      if (window.top) window.top.location.href = '/#/projects'
      else window.location.href = '/#/projects'
    } catch {
      window.location.href = '/#/projects'
    }
  }

  return {
    user,
    initialized,
    isAuthenticated,
    isAdmin,
    mustChangePassword,
    restore,
    updateProfile,
    logout
  }
})