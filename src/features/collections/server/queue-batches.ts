/**
 * Collect the complete visible queue using bounded, keyset-ordered reads.
 * The caller must sort each read by a unique ID and apply ID > after to the same
 * authorization scope. Advancing by value also works when the prior row was deleted.
 * A failed read rejects instead of returning a partial queue as if it were complete.
 */
export async function collectQueueBatches<Row extends { id: string }, Fact>(
  read: (after: string | undefined, limit: number) => Promise<Row[]>,
  map: (row: Row) => Fact,
  limit = 500
): Promise<Fact[]> {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Invalid queue batch size.");
  const facts: Fact[] = [];
  let after: string | undefined;
  for (;;) {
    const rows = await read(after, limit);
    for (const row of rows) facts.push(map(row));
    if (rows.length < limit) return facts;
    const lastId = rows[rows.length - 1].id;
    if (lastId === after) throw new Error("Collections queue cursor did not advance.");
    after = lastId;
  }
}
