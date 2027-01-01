const express = require("express");

const {
  getOverviewStats,
  getAllManagers,
  updateManagerStatus,
  getAllTransactions,
  listCustomers,
  listProducts,
  listOrders,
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

router.get("/customers", listCustomers);
router.get("/products", listProducts);
router.get("/orders", listOrders);

module.exports = router;
