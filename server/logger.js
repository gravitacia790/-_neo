// Keep diagnostic metadata flat. Never forward recipients, exception text,
// provider response bodies, message previews or headers to the general log.
const numericFields = new Set(['inputTokens', 'outputTokens', 'port', 'status']);
const diagnosticFields = new Set(['method', 'label', 'purpose', 'nodeEnv', 'signal', 'code']);

function diagnosticMeta(meta) {
  const result = {};
  for (const [key, value] of Object.entries(meta || {})) {
    if (numericFields.has(key) && Number.isFinite(value)) result[key] = value;
    if (diagnosticFields.has(key) && typeof value === 'string' && /^[a-zA-Z0-9_.[\]-]{1,50}$/.test(value)) {
      result[key] = value;
    }
  }
  return result;
}

function log(level, event, meta) {
  const payload = {
    ts: new Date().toISOString(),
    level,
    event,
    ...diagnosticMeta(meta),
  };
  const line = JSON.stringify(payload);
  if (level === 'error') {
    console.error(line);
    return;
  }
  if (level === 'warn') {
    console.warn(line);
    return;
  }
  console.log(line);
}

// Use only the route definition. A raw URL can include search text, names or tokens.
// Routers in server.js are mounted on fixed paths, without dynamic parameters.
function requestPath(req) {
  const pattern = req.route?.path;
  if (typeof pattern !== 'string') return '[static or unmatched]';
  return (req.baseUrl || '') + pattern;
}

module.exports = {
  requestPath,
  info(event, meta) {
    log('info', event, meta);
  },
  warn(event, meta) {
    log('warn', event, meta);
  },
  error(event, meta) {
    log('error', event, meta);
  },
};
