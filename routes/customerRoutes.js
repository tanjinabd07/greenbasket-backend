const express = require("express");

const c = require("../controllers/customerController");
const { verifyToken } = require("../middleware/verifyToken");

const router = express.Router();

router.use(verifyToken);

router.get("/overview", c.getOverview);
router.get("/orders", c.getOrders);
router.post("/orders/:id/cancel", c.cancelOrder);
router.get("/payments/:sessionId", c.getPaymentStatus);
router.get("/profile", c.getProfile);
router.patch("/profile", c.updateProfile);

module.exports = router;
