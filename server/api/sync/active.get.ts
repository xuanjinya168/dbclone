// GET /api/sync/active  返回当前正在运行或暂停的活动任务，供页面刷新后自动恢复监控。
export default defineEventHandler(async () => {
  return core.getActiveJob();
});
