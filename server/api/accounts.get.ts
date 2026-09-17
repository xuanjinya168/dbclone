export default defineEventHandler(async () => {
  return core.listAccounts();
});
