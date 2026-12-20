import { executeCli } from './cliRunner.js';

const exitCode = executeCli(process.argv.slice(2));
if (exitCode !== 0) {
  process.exitCode = exitCode;
}
