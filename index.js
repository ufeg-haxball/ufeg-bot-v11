async function main() {
  const { startProductionRoom } = require('./src/bootstrap/create-room');
  await startProductionRoom();
}
main().catch(error => {
  const configurable = ['invalid_server_configuration','invalid_database_configuration','invalid_announcement_configuration'].includes(error.code);
  console.error(`Oda baslatilamadi: ${configurable ? error.message : error.code || 'startup_failed'}`);
  process.exitCode = 1;
});
