'use strict';

// Loaded only by the isolated SMTP-failure HTTP regression test.
// Keep the server in test mode for its local PostgreSQL connection, while
// exercising auth.register's production SMTP fail-closed branch.
const nodemailer = require('nodemailer');
nodemailer.createTransport = () => ({
  async verify() {
    throw new Error('Simulated SMTP connection/authentication failure');
  },
  close() {}
});

const Module = require('node:module');
const path = require('node:path');
const originalLoad = Module._load;

Module._load = function (request, parent, isMain) {
  const loaded = originalLoad.call(this, request, parent, isMain);
  if (request === './auth' && parent && path.basename(parent.filename) === 'server.js' &&
      !loaded.__smtpProductionTestWrapped) {
    const originalRegister = loaded.register;
    loaded.register = async function (...args) {
      const previousNodeEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        return await originalRegister.apply(this, args);
      } finally {
        if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previousNodeEnv;
      }
    };
    Object.defineProperty(loaded, '__smtpProductionTestWrapped', { value: true });
  }
  return loaded;
};
