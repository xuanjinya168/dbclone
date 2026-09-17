// POST /api/accounts  新建或更新常用账号。带 id 则覆盖，不带 id 则新增。
export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  return core.saveAccount(body);
});
