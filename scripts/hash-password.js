'use strict';

const crypto = require('node:crypto');
const readline = require('node:readline');

const terminal = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: true });
terminal.question('Password: ', (password) => {
  terminal.close();
  if (password.length < 8) {
    console.error('\nUse a password containing at least 8 characters.');
    process.exitCode = 1;
    return;
  }
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  process.stdout.write(`scrypt$${salt.toString('hex')}$${hash.toString('hex')}\n`);
});
