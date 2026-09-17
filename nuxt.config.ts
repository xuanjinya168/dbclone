export default defineNuxtConfig({
  compatibilityDate: "2025-07-15",
  modules: ["@nuxt/ui"],
  devtools: { enabled: false },
  devServer: {
    port: 3001,
  },
  css: ["~/assets/css/main.css"],
  app: {
    head: {
      title: "MySQL 同步工具 · Nuxt",
      htmlAttrs: { lang: "zh-CN" },
    },
  },
  nitro: {
    externals: {
      traceInclude: ["mysql2"],
    },
  },
});
