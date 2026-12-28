const express = require('express');
const router = express.Router();
const boardController = require('../controllers/boardController');

router.get('/overview', boardController.overview);
router.get('/settings', boardController.getSettings);
router.put('/settings', boardController.saveSettings);
router.get('/project/:id', boardController.detail);
router.put('/project/:id/master', boardController.updateMaster);

module.exports = router;
