'use strict';

// Loaded only by the isolated production-mode HTTP regression test.
const nodemailer = require('nodemailer');
nodemailer.createTransport = () => ({
  async verify() {
    throw new Error('Simulated SMTP connection/authentication failure');
  },
  close() {}
});
