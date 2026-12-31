const express = require("express");

const { createCheckoutSession } = require("../controllers/paymentController");

const { verifyToken } = require("../middleware/verifyToken");

const router = express.Router();

// Customer must be logged in
router.post("/create-checkout-session", verifyToken, createCheckoutSession);

module.exports = router;
