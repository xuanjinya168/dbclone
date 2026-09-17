// POST /api/sync/:id/pause|resume|stop
// 文件路径里的 [id] [action] 就是路由参数，Nuxt 会自动解析。
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id") || "";
  const action = getRouterParam(event, "action") || "";
  if (action === "pause") return core.pauseJob(id);
  if (action === "resume") return core.resumeJob(id);
  if (action === "stop") return core.stopJob(id);
  return { success: false, message: "未知操作" };
});
