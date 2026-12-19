module.exports = {
  testEnvironment: './tests/jestNodeEnvironment.js',
  testMatch: ['**/tests/**/*.test.js'],
  collectCoverageFrom: [
    'src/**/*.js',
    '!src/server.js',
    '!src/scripts/**'
  ],
  coverageThreshold: {
    global: {
      branches: 70,
      functions: 90,
      lines: 85,
      statements: 85
    }
  },
  testTimeout: 30000
};
