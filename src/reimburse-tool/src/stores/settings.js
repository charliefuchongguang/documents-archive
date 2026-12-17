import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { useAuthStore } from './auth'

const PROFILE_KEY = 'reimburse-profile'

function readLocalProfile() {
  try {
    const raw = localStorage.getItem(PROFILE_KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function writeLocalProfile(profile) {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(profile))
  } catch {
    // 忽略写入失败
  }
}

/**
 * 个人信息（部门 / 出差人）：默认取归档账号的姓名与部门，本地可改
 */
export const useSettingsStore = defineStore('settings', () => {
  const auth = useAuthStore()

  const profile = ref({
    department: '',
    reimburser: ''
  })
  let touched = false

  function syncFromAuth() {
    const local = readLocalProfile()
    const u = auth.user || {}
    profile.value = {
      department: touched ? (local?.department ?? '') : (local?.department ?? u.department ?? ''),
      reimburser: touched ? (local?.reimburser ?? '') : (local?.reimburser ?? u.reimburser ?? u.nickname ?? '')
    }
  }

  watch(() => auth.user, syncFromAuth, { immediate: true })

  /**
   * 修改个人信息（仅本地保存）
   */
  function updateProfile(key, value) {
    touched = true
    profile.value[key] = value
    writeLocalProfile({ ...profile.value })
  }

  return {
    profile,
    updateProfile,
    syncFromAuth
  }
})