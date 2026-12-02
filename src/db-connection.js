const fs = require('fs');

function connectionOptions(connectionString) {
    const supabase = /\.supabase\.(co|com)$/i.test(new URL(connectionString).hostname);
    const caPath = process.env.PGSSLROOTCERT;
    return {
        connectionString,
        connectionTimeoutMillis: 10000,
        ssl: caPath ? { ca: fs.readFileSync(caPath, 'utf8'), rejectUnauthorized: true } : (supabase || undefined),
    };
}

module.exports = { connectionOptions };
