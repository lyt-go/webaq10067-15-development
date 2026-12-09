/* 先于业务模块求值注册浏览器全局，供 local-store 的 localStorage 落盘使用。 */
const store = new Map<string, string>()
const localStorageMock = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => {
    store.set(k, v)
  },
  removeItem: (k: string) => {
    store.delete(k)
  },
  clear: () => store.clear(),
}
;(globalThis as Record<string, unknown>).window = { localStorage: localStorageMock }
