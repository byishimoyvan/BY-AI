const { Client } = require('pg');

async function main() {
  const c = new Client({ connectionString: 'postgresql://postgres:postgres@localhost:5432/postgres' });
  await c.connect();
  const r = await c.query("SELECT 1 FROM pg_database WHERE datname='byai'");
  if (r.rowCount === 0) {
    await c.query('CREATE DATABASE byai');
    console.log('created database byai');
  } else {
    console.log('database byai already exists');
  }
  await c.end();
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});