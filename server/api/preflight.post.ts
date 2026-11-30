// POST /api/preflight  执行覆盖克隆前的目标库连通性与已有表影响面预检。
export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  return core.preflightCheck(body);
});
