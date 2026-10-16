// Nuxt 应用总配置。改这里通常要重启 dev，热更新不一定生效。
export default defineNuxtConfig({
  compatibilityDate: "2025-07-15",
  // 注册官方 UI 模块后，UButton / UCard 等会自动导入，不用自己写 import
  modules: ["@nuxt/ui"],
  devtools: { enabled: false },
  devServer: {
    // 必须写 0.0.0.0。只写 port 时 Vite 默认绑 localhost，
    // Windows 上常解析成 IPv6 的 ::1，导致 127.0.0.1 打不开。
    host: "0.0.0.0",
    port: 3001,
  },
  ui: {
    // 关掉 @nuxt/fonts，避免启动时去拉 Google Fonts 超时卡住页面
    fonts: false,
  },
  css: ["~/assets/css/main.css"],
  app: {
    head: {
      title: "DbClone · 库克隆",
      htmlAttrs: { lang: "zh-CN" },
    },
  },
  nitro: {
    externals: {
      // 打包服务端时把 mysql2 及其原生依赖打进去，否则运行时报模块找不到
      traceInclude: ["mysql2", "@clickhouse/client"],
    },
  },
});
