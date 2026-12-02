module.exports = process.env.DATABASE_URL ? require('./postgres-store') : require('./file-store');
