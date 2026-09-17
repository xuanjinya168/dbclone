// POST /api/test-connection  用传入的 host/port/user/password 执行 SELECT 1。
export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  return core.testConnection(body);
});
