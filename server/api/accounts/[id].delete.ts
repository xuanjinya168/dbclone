// DELETE /api/accounts/:id
export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, "id") || "";
  return core.deleteAccount(id);
});
