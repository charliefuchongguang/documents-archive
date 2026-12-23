import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { resolve } from 'path'

// 财务工具箱（出纳工具）· 构建产物输出到归档系统静态目录 tools/finance-toolbox/
export default defineConfig({
  base: '/tools/finance-toolbox/',
  plugins: [vue()],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src')
    }
  },
  build: {
    outDir: resolve(__dirname, '../archive-helper/tools/finance-toolbox'),
    emptyOutDir: true
  },
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true
      }
    }
  }
})
