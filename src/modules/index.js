const config = require('../config');
const db = require('../db');
const logger = require('../utils/logger');

const { createUserModule } = require('./userModule');
const { createWithdrawalModule } = require('./withdrawalModule');
const { createDepositModule } = require('./depositModule');

const userModule = createUserModule({ db, logger });
const withdrawalModule = createWithdrawalModule({ db, config, userModule });
const depositModule = createDepositModule({ db, config, userModule, logger });

module.exports = {
  userModule,
  withdrawalModule,
  depositModule,
  createUserModule,
  createWithdrawalModule,
  createDepositModule
};
