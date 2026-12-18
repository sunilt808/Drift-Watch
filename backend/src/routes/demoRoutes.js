const express = require('express');
const { createDemoController } = require('../controllers/driftController');

function createDemoRouter({ hashPepper }) {
  const router = express.Router();
  const demoController = createDemoController(hashPepper);

  router.post('/seed', demoController.seedDemo);

  return router;
}

module.exports = {
  createDemoRouter
};
