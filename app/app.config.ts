// 运行时主题：对齐 Norman 1-to-1 语义色体系（主行动色与成功色、活跃态彻底解耦）。
// 具体色值在 app/assets/css/main.css 中绑定到暖米白 / 暖炭黑 Studio 令牌。
export default defineAppConfig({
  ui: {
    colors: {
      primary: "orange",
      info: "sky",
      success: "emerald",
      warning: "amber",
      error: "red",
      neutral: "stone",
    },
  },
});
