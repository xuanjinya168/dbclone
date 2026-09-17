// GET /api/accounts  读取 data/db-accounts.json 里保存的常用账号。
export default defineEventHandler(async () => {
  return core.listAccounts();
});
