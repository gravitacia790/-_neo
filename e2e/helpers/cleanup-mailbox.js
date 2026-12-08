const fs = require('fs');
const path = require('path');
module.exports = async () => {
  const mailbox = process.env.E2E_MAILBOX;
  if (mailbox && path.basename(path.dirname(mailbox)).startsWith('gravitacia-e2e-mail-')) {
    fs.rmSync(path.dirname(mailbox), { recursive: true, force: true });
  }
};
