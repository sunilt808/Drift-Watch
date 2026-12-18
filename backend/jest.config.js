module.exports = {
  testEnvironment: './tests/jestNodeEnvironment.js',
  testMatch: ['**/tests/**/*.test.js'],
  collectCoverageFrom: [
    'src/**/*.js',
    '!src/server.js',
    '!src/scripts/**'
  ],
  testTimeout: 30000
};
