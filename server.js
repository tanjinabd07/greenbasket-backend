const dns = require("dns");
dns.setServers(["8.8.8.8", "1.1.1.1"]);

require("dotenv").config();

const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");

const { connectDB } = require("./config/db");

const { verifyToken, verifyRole } = require("./middleware/verifyToken");

const adminRoutes = require("./routes/adminRoutes");
const productRoutes = require("./routes/productRoutes");
const paymentRoutes = require("./routes/paymentRoutes");
const webhookRoutes = require("./routes/webhookRoutes");
const managerRoutes = require("./routes/managerRoutes");
const customerRoutes = require("./routes/customerRoutes");
const aiRoutes = require("./routes/aiRoutes");
const storeRoutes = require("./routes/storeRoutes");

const app = express();

// Render proxy-র পেছনে আসল client IP পাওয়ার জন্য
app.set("trust proxy", 1);

app.use(
  cors({
    origin: process.env.CLIENT_URL || "http://localhost:3000",
    credentials: true,
  }),
);

// Stripe Webhook MUST come before express.json()
app.use("/api/webhooks/stripe", webhookRoutes);

app.use(express.json());
app.use(cookieParser());

// API Routes
app.use("/api/products", productRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/manager", managerRoutes);
app.use("/api/customer", customerRoutes);
app.use("/api/ai", aiRoutes);
app.use("/api/stores", storeRoutes);

// Home Route
app.get("/", (req, res) => {
  res.send("GreenBasket Backend is Running!");
});

// Authenticated User
app.get("/api/me", verifyToken, (req, res) => {
  res.json({ user: req.user });
});

// Manager Check
app.get(
  "/api/manager/check",
  verifyToken,
  verifyRole("manager"),
  (req, res) => {
    res.json({
      message: "Welcome, manager!",
      user: req.user,
    });
  },
);

const PORT = process.env.PORT || 5000;

const startServer = async () => {
  try {
    await connectDB();

    app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
    });
  } catch (error) {
    console.error("Server startup failed:", error);
    process.exit(1);
  }
};

startServer();
