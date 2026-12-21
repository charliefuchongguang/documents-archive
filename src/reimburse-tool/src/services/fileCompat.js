/**
 * 文件系统兼容层
 * - 安全上下文（HTTPS / localhost）且浏览器支持时，使用 File System Access API（可直接读写本地目录）
 * - HTTP 非安全上下文（如测试环境）或浏览器不开放该 API 时，降级为兼容模式：
 *   发票通过 <input webkitdirectory> 只读读取（内存中的 File 句柄）；
 *   生成结果写入内存 ZIP，最后以浏览器下载方式保存
 */
import JSZip from 'jszip'

/** 是否可用 File System Access API（写目录） */
export function hasFsaSupport() {
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function'
}

/** 是否支持文件夹选择（webkitdirectory） */
export function canPickFolder() {
  if (typeof document === 'undefined') return false
  return 'webkitdirectory' in document.createElement('input')
}

/** 用 File 模拟 FileSystemFileHandle（仅实现 getFile） */
export function createMemoryFileHandle(file) {
  return {
    kind: 'file',
    name: file.name,
    async getFile() {
      return file
    }
  }
}

/**
 * 创建内存 ZIP 输出句柄（兼容 FileSystemDirectoryHandle 的最小接口）
 * 支持 getDirectoryHandle / getFileHandle / createWritable / write / close
 * @returns {{ handle: Object, toBlob: () => Promise<Blob> }}
 */
export function createZipOutputHandle() {
  const zip = new JSZip()

  function joinPath(parts) {
    return parts.filter(Boolean).join('/')
  }

  function makeDirHandle(parts) {
    return {
      kind: 'directory',
      name: parts[parts.length - 1] || '',
      async getDirectoryHandle(name) {
        return makeDirHandle([...parts, name])
      },
      async getFileHandle(name) {
        return {
          kind: 'file',
          name,
          async createWritable() {
            const chunks = []
            return {
              async write(data) {
                chunks.push(data)
              },
              async close() {
                const blob = new Blob(chunks)
                const ab = await blob.arrayBuffer()
                zip.file(joinPath([...parts, name]), ab)
              }
            }
          }
        }
      }
    }
  }

  return {
    handle: makeDirHandle([]),
    async toBlob() {
      return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } })
    }
  }
}

/** 触发浏览器下载 */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  setTimeout(() => {
    try { URL.revokeObjectURL(url) } catch { /* 忽略 */ }
    try { a.remove() } catch { /* 忽略 */ }
  }, 3000)
}

/**
 * 保存 Blob：有 showSaveFilePicker 则弹出另存为，否则直接触发浏览器下载
 */
export async function saveBlob(blob, suggestedName, accept) {
  if (typeof window.showSaveFilePicker === 'function') {
    const handle = await window.showSaveFilePicker({
      suggestedName,
      types: accept ? [accept] : undefined
    })
    const writable = await handle.createWritable()
    await writable.write(blob)
    await writable.close()
    return
  }
  downloadBlob(blob, suggestedName)
}