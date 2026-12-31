const express = require("express");
const multer = require("multer");

const {
  getOverview,
  getOrders,
  updateOrderStatus,
  getProfile,
  updateProfile,
  uploadImage,
} = require("../controllers/managerController");

const { verifyToken, verifyRole } = require("../middleware/verifyToken");

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024 },
  fileFilter: (req, file, cb) =>
    cb(null, /^image\/(jpe?g|png|webp|gif)$/.test(file.mimetype)),
});

router.use(verifyToken, verifyRole("manager"));

router.get("/overview", getOverview);
router.get("/orders", getOrders);
router.patch("/orders/:id/status", updateOrderStatus);
router.get("/profile", getProfile);
router.patch("/profile", updateProfile);

router.post("/upload", (req, res) => {
  upload.single("image")(req, res, (error) => {
    if (error) {
      return res.status(400).json({ message: "Image must be under 3 MB." });
    }
    return uploadImage(req, res);
  });
});

module.exports = router;