// GET /api/sync/:id  前端每 800ms 来拉一次任务快照（进度、正在跑的表、结果）。
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id") || "";
  return core.getJob(id);
});
