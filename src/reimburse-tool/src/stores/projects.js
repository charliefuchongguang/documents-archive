import { defineStore } from 'pinia'
import { ref } from 'vue'
import { apiRequest } from '@/services/api'

/**
 * 归档项目列表（供 Step3「项目」下拉选择）
 */
export const useProjectsStore = defineStore('projects', () => {
  const projects = ref([])
  const loaded = ref(false)
  const loading = ref(false)

  async function load() {
    if (loading.value) return
    loading.value = true
    try {
      const res = await apiRequest('/projects')
      projects.value = res.projects || []
      loaded.value = true
    } catch (e) {
      console.error('加载归档项目失败：', e)
    } finally {
      loading.value = false
    }
  }

  function reset() {
    projects.value = []
    loaded.value = false
  }

  function getById(id) {
    return projects.value.find((p) => p.id === id) || null
  }

  return { projects, loaded, loading, load, reset, getById }
})