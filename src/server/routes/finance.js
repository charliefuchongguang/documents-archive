const express = require('express');
const router = express.Router();
const financeController = require('../controllers/financeController');

router.get('/categories', financeController.listCategories);
router.post('/categories', financeController.createCategory);
router.put('/categories/:key', financeController.updateCategory);
router.delete('/categories/:key', financeController.deleteCategory);
router.get('/flows', financeController.listFlows);
router.post('/flows/import', financeController.importFlows);
router.post('/flows', financeController.createFlow);
router.post('/flows/:id/reverse', financeController.reverseFlow);
router.get('/project/:projectId', financeController.projectFinance);

module.exports = router;
