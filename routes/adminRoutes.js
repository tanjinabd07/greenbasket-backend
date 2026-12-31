const express = require("express");

const {
  getOverviewStats,
  getAllManagers,
  updateManagerStatus,
  getAllTransactions,
} = require("../controllers/adminController");

const { verifyToken, verifyRole } = require("../middleware/verifyToken");

const router = express.Router();

// All routes require Admin authentication
router.use(verifyToken, verifyRole("admin"));

// Admin Dashboard Overview
router.get("/overview", getOverviewStats);

// Get all managers
router.get("/managers", getAllManagers);

// Activate / Deactivate manager
router.patch("/managers/:id/status", updateManagerStatus);

// Get payment transactions
router.get("/transactions", getAllTransactions);

module.exports = router;
