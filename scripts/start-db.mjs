import EmbeddedPostgres from 'embedded-postgres';

const dataDir = process.env.PG_DATA_DIR || './.local/postgres/data';
const port = Number(process.env.PG_PORT || 5432);
const user = process.env.PG_USER || 'postgres';
const password = process.env.PG_PASSWORD || 'postgres';

const pg = new EmbeddedPostgres({
  databaseDir: dataDir,
  user,
  password,
  port,
  persistent: true,
});

async function main() {
  console.log(`Starting embedded PostgreSQL on port ${port}...`);
  await pg.initialise();
  await pg.start();
  console.log('Embedded PostgreSQL started.');
  process.on('SIGINT', async () => {
    await pg.stop();
    process.exit(0);
  });
  process.on('SIGTERM', async () => {
    await pg.stop();
    process.exit(0);
  });
  setInterval(() => {}, 1 << 30);
}

main().catch((err) => {
  console.error('Failed to start embedded PostgreSQL', err);
  process.exit(1);
});