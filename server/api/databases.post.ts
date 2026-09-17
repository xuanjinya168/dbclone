// POST /api/databases  列出源实例上的业务库，会过滤 mysql / sys 等系统库。
export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  return core.listDatabases(body);
});
