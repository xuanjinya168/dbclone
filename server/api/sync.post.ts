// POST /api/sync  启动一次同步。body 里带源/目标连接、勾选的表、并行度和批次大小。
export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  return core.startSync(body);
});
