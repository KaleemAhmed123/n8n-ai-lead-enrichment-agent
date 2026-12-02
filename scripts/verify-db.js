require('dotenv').config();
const { Client } = require('pg');
class VerificationError extends Error {}

async function verify() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new VerificationError('Set DATABASE_URL in the root .env and retry.');
  }

  let uri;
  try {
    uri = new URL(connectionString);
    if (!['postgres:', 'postgresql:'].includes(uri.protocol) || !uri.hostname) {
      throw new Error();
    }
  } catch {
    throw new VerificationError('DATABASE_URL must be a complete PostgreSQL connection URI.');
  }

  const client = new Client({
    connectionString,
    connectionTimeoutMillis: 10000,
    query_timeout: 10000,
    ssl: /\.supabase\.(com|co)$/i.test(uri.hostname) ? true : undefined,
  });
  try {
    await client.connect();
    const required = ['packages', 'package_rows', 'results', 'usage'];
    const { rows } = await client.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name = ANY($1::text[])",
      [required]
    );
    const missing = required.filter(name => !rows.some(row => row.table_name === name));
    if (missing.length) {
      throw new VerificationError('Connected. Missing or inaccessible tables: ' + missing.join(', '));
    }
    console.log('Connected. All four required tables are visible in the public schema.');
  } finally {
    await client.end();
  }
}

verify().catch(error => {
  // Driver errors can contain connection details. Only print our own messages or a safe code.
  const code = /^[A-Z0-9_]+$/.test(error.code || '') ? error.code : 'connection error';
  console.error(error instanceof VerificationError ? error.message : 'Database check failed (' + code + ').');
  if (code === 'SELF_SIGNED_CERT_IN_CHAIN') {
    console.error('Set NODE_EXTRA_CA_CERTS to the downloaded Supabase CA certificate before running npm.');
  }
  process.exitCode = 1;
});
