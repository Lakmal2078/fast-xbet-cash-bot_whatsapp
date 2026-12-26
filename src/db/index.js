const config = require('../config');
const logger = require('../utils/logger');
const { createDatabase } = require('./factory');

const defaultDb = createDatabase(config.DATABASE_FILE, { logger });

module.exports = {
  ...defaultDb,
  createDatabase
};
