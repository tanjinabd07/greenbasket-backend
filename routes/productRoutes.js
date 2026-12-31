const express = require("express");

const {
  getProducts,
  getMyProducts,
  getSpecialOffers,
  getSingleProduct,
  addProduct,
  updateProduct,
  deleteProduct,
} = require("../controllers/productController");

const { verifyToken, verifyRole } = require("../middleware/verifyToken");

const router = express.Router();

// Public routes
router.get("/", getProducts);
router.get("/offers", getSpecialOffers);

// Manager: Get own products
router.get("/my-products", verifyToken, verifyRole("manager"), getMyProducts);

// Get single product
router.get("/:id", getSingleProduct);

// Manager protected routes
router.post("/", verifyToken, verifyRole("manager"), addProduct);

router.patch("/:id", verifyToken, verifyRole("manager"), updateProduct);

router.delete("/:id", verifyToken, verifyRole("manager"), deleteProduct);

module.exports = router;
