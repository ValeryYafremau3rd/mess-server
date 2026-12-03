'use strict';
const { loadConfig } = require('./config');
const { createDatabase } = require('./db');
const { createApplication } = require('./app');
const { cleanup } = require('./cleanup');

async function main() {
  const config = loadConfig(),
    db = createDatabase(config);
  let service, timer;
  try {
    await db.query('SELECT 1 FROM {{migrations}} LIMIT 1');
    service = createApplication(db, config);
    let running = false;
    const sweep = async () => {
      if (running) return;
      running = true;
      try {
        for (const id of await cleanup(db))
          service.io.in('user:' + id).disconnectSockets(true);
      } catch {
        console.error('Expiry cleanup failed; retrying next minute');
      } finally {
        running = false;
      }
    };
    await sweep();
    timer = setInterval(() => void sweep(), 60000);
    timer.unref();
    await new Promise((resolve, reject) => {
      service.server.once('error', reject);
      service.server.listen(config.port, config.host, resolve);
    });
    console.log(
      `Messaging service listening on port ${service.server.address().port}`,
    );
    let stopping = false;
    for (const signal of ['SIGINT', 'SIGTERM'])
      process.once(signal, () => {
        if (stopping) return;
        stopping = true;
        clearInterval(timer);
        const deadline = setTimeout(() => process.exit(1), 10000);
        deadline.unref();
        void service
          .close()
          .then(() => db.close())
          .then(() => {
            clearTimeout(deadline);
          });
      });
  } catch (error) {
    if (timer) clearInterval(timer);
    if (service) await service.close();
    await db.close();
    throw error;
  }
}
if (require.main === module)
  main().catch((error) => {
    console.error(
      'Startup failed:',
      error.code || 'check configuration and run npm run db:migrate',
    );
    process.exitCode = 1;
  });
module.exports = { main };
