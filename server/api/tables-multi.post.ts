// POST /api/tables-multi  按勾选的多个库名，一次查出每个库的表和大约行数。
export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  return core.listTablesMulti(body);
});
