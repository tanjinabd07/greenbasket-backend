const express = require("express");

const {
  registerUser,
  loginUser,
  getCurrentUser,
  logoutUser,
} = require("../controllers/authController");

const {
  startGoogleAuth,
  googleAuthCallback,
} = require("../controllers/googleAuthController");

const { verifyToken } = require("../middleware/verifyToken");

const router = express.Router();

// Email and Password Authentication
router.post("/register", registerUser);
router.post("/login", loginUser);
router.get("/me", verifyToken, getCurrentUser);
router.post("/logout", logoutUser);

// Google Authentication
router.get("/google", startGoogleAuth);
router.get("/google/callback", googleAuthCallback);

module.exports = router;
