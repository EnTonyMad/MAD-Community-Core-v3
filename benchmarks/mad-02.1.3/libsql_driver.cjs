// Local embedded libSQL only; file: runtime never connects to Turso Cloud.
const readline = require('node:readline');
const fs = require('node:fs');
const path = process.argv[2];
const clientModule = require(process.argv[3]);
const { createClient } = clientModule;
let client;

async function execute(message) {
  const { op, payload } = message;
  if (op === 'init') {
    client = createClient({ url: `file:${path}` });
    await client.execute('CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
    await client.execute('CREATE TABLE IF NOT EXISTS conflicts (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
    await client.execute('CREATE TABLE IF NOT EXISTS access_state (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
    return null;
  }
  if (op === 'put') {
    await client.execute({ sql: 'INSERT INTO records VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body',
      args: [payload.id, JSON.stringify(payload.body)] });
    return null;
  }
  if (op === 'load') {
    const tx = await client.transaction('write');
    try {
      for (const row of payload) await tx.execute({ sql: 'INSERT INTO records VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body',
        args: [`${row._collection}/${row.id}`, JSON.stringify(row)] });
      await tx.commit();
    } catch (e) { await tx.rollback(); throw e; }
    return null;
  }
  if (op === 'read') {
    const result = await client.execute('SELECT body FROM records ORDER BY id');
    return result.rows.map(row => JSON.parse(row.body));
  }
  if (op === 'get') {
    const result = await client.execute({ sql: 'SELECT body FROM records WHERE id=?', args: [payload] });
    return result.rows.length ? JSON.parse(result.rows[0].body) : null;
  }
  if (op === 'get_authority') {
    const result = await client.execute({ sql: 'SELECT body FROM access_state WHERE id=?', args: [payload] });
    return result.rows.length ? JSON.parse(result.rows[0].body) : null;
  }
  if (op === 'list') {
    const result = await client.execute({ sql: 'SELECT body FROM records WHERE id LIKE ? ORDER BY id', args: [`${payload}/%`] });
    return result.rows.map(row => JSON.parse(row.body));
  }
  if (op === 'conflict' || op === 'authority') {
    const table = op === 'conflict' ? 'conflicts' : 'access_state';
    await client.execute({ sql: `INSERT INTO ${table} VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body`,
      args: [payload.id, JSON.stringify(payload.body)] });
    return null;
  }
  if (op === 'aggregate') {
    const result = await client.execute('SELECT COUNT(*) AS n FROM records');
    return Number(result.rows[0].n);
  }
  if (op === 'metadata') {
    const conflicts = await client.execute('SELECT id, body FROM conflicts ORDER BY id');
    const authority = await client.execute('SELECT id, body FROM access_state ORDER BY id');
    return { conflicts: conflicts.rows.map(row => [row.id, JSON.parse(row.body)]),
      authority: authority.rows.map(row => [row.id, JSON.parse(row.body)]) };
  }
  if (op === 'close') { await client.close(); client = null; return null; }
  throw new Error(`unknown operation ${op}`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async line => {
  let op;
  try {
    const message = JSON.parse(line); op = message.op;
    process.stdout.write(JSON.stringify({ ok: true, result: await execute(message) }) + '\n');
  } catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(error.stack || error) }) + '\n');
  }
  if (op === 'close') rl.close();
});
