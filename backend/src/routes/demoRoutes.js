const express = require('express');
const { createDemoController } = require('../controllers/driftController');

const { requireWriteAccess } = require('../middleware/rbac');

function createDemoRouter({ hashPepper }) {
  const router = express.Router();
  const demoController = createDemoController(hashPepper);

  router.get('/datasets', demoController.listDatasets);
  router.post('/seed', requireWriteAccess, demoController.seedDemo);

  return router;
}

module.exports = {
  createDemoRouter
};
