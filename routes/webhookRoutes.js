const express = require("express");

const { handleStripeWebhook } = require("../controllers/webhookController");

const router = express.Router();

// Stripe requires the original raw request body
router.post(
  "/",
  express.raw({ type: "application/json" }),
  handleStripeWebhook,
);

module.exports = router;
