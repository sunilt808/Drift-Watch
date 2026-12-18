const crypto = require('crypto');

const metricsState = {
  startedAt: Date.now(),
  totalRequests: 0,
  statusCounts: { '2xx': 0, '4xx': 0, '5xx': 0 }
};

function requestContextMiddleware(nodeEnv) {
  return (req, res, next) => {
    const requestId = req.header('X-Request-Id') || crypto.randomUUID();
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const start = Date.now();
    res.on('finish', () => {
      metricsState.totalRequests += 1;
      if (res.statusCode >= 500) metricsState.statusCounts['5xx'] += 1;
      else if (res.statusCode >= 400) metricsState.statusCounts['4xx'] += 1;
      else if (res.statusCode >= 200 && res.statusCode < 300) metricsState.statusCounts['2xx'] += 1;

      if (nodeEnv !== 'test') {
        console.log(
          JSON.stringify({
            ts: new Date().toISOString(),
            level: res.statusCode >= 500 ? 'error' : 'info',
            requestId,
            method: req.method,
            path: req.originalUrl,
            status: res.statusCode,
            durationMs: Date.now() - start
          })
        );
      }
    });
    next();
  };
}

function getRuntimeMetrics() {
  return {
    uptimeSeconds: Math.floor((Date.now() - metricsState.startedAt) / 1000),
    totalRequests: metricsState.totalRequests,
    statusCounts: { ...metricsState.statusCounts }
  };
}

module.exports = {
  requestContextMiddleware,
  getRuntimeMetrics
};
