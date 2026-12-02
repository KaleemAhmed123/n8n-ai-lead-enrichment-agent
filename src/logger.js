/**
 * Tiny zero-dependency structured logger. One JSON line per event to stdout
 * (errors to stderr). On Render/most hosts, stdout is captured automatically,
 * so this is the simplest possible "visibility" with no extra infrastructure.
 *
 * Usage:  logger.info('llm_call', { provider, model, latencyMs, totalTokens })
 *         const log = logger.child({ jobId }); log.info('job_start', { total })
 *
 * Levels via LOG_LEVEL (debug|info|warn|error, default info). Silent under
 * NODE_ENV=test unless LOG_LEVEL is set. NEVER log secrets, prompts or PII.
 *
 * ponytail: hand-rolled, no dep. Swap for `pino` if you need transports/redaction.
 */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

let MIN = LEVELS[(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? 20;
if (process.env.NODE_ENV === 'test') MIN = Infinity; // keep test output clean

function emit(level, event, fields) {
    if (LEVELS[level] < MIN) return;
    const line = JSON.stringify({ t: new Date().toISOString(), level, event, ...fields });
    (level === 'error' ? process.stderr : process.stdout).write(line + '\n');
}

function make(base) {
    return {
        debug: (event, fields) => emit('debug', event, { ...base, ...fields }),
        info: (event, fields) => emit('info', event, { ...base, ...fields }),
        warn: (event, fields) => emit('warn', event, { ...base, ...fields }),
        error: (event, fields) => emit('error', event, { ...base, ...fields }),
        child: (extra) => make({ ...base, ...extra }),
    };
}

module.exports = make({});
