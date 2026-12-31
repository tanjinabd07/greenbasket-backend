const { getDB } = require("../config/db");
const { ObjectId } = require("mongodb");

// Manager ID query (supports string and legacy ObjectId)
const getManagerQuery = (managerId) => {
  const ids = [String(managerId)];

  if (ObjectId.isValid(String(managerId))) {
    ids.push(new ObjectId(String(managerId)));
  }

  return { managerId: { $in: ids } };
};

// Get all active products (Public)
const getProducts = async (req, res) => {
  try {
    const db = getDB();

    const products = await db
      .collection("products")
      .find({ isActive: { $ne: false } })
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({
      success: true,
      count: products.length,
      products,
    });
  } catch (error) {
    console.error("Get Products Error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch products",
    });
  }
};

// Get logged-in manager's own products
const getMyProducts = async (req, res) => {
  try {
    const db = getDB();

    const products = await db
      .collection("products")
      .find(getManagerQuery(req.user.id))
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({
      success: true,
      count: products.length,
      products,
    });
  } catch (error) {
    console.error("Get My Products Error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch your products",
    });
  }
};

// Get active discounted products
const getSpecialOffers = async (req, res) => {
  try {
    const db = getDB();

    const products = await db
      .collection("products")
      .find({
        isActive: { $ne: false },
        discount: { $gt: 0 },
      })
      .sort({ discount: -1 })
      .toArray();

    res.status(200).json({
      success: true,
      count: products.length,
      products,
    });
  } catch (error) {
    console.error("Special Offers Error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch special offers",
    });
  }
};

// Get single product
const getSingleProduct = async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid product ID",
      });
    }

    const db = getDB();

    const product = await db.collection("products").findOne({
      _id: new ObjectId(id),
    });

    if (!product) {
      return res.status(404).json({
        success: false,
        message: "Product not found",
      });
    }

    res.status(200).json({
      success: true,
      product,
    });
  } catch (error) {
    console.error("Single Product Error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch product",
    });
  }
};

// Add new product (Manager only)
const addProduct = async (req, res) => {
  try {
    const {
      name,
      image,
      category,
      unit,
      price,
      discount = 0,
      stock = 0,
      description = "",
    } = req.body;

    if (
      typeof name !== "string" ||
      !name.trim() ||
      typeof image !== "string" ||
      !image.trim() ||
      typeof category !== "string" ||
      !category.trim() ||
      typeof unit !== "string" ||
      !unit.trim() ||
      !Number.isFinite(Number(price)) ||
      Number(price) <= 0 ||
      !Number.isFinite(Number(discount)) ||
      Number(discount) < 0 ||
      Number(discount) >= 100 ||
      !Number.isInteger(Number(stock)) ||
      Number(stock) < 0
    ) {
      return res.status(400).json({
        success: false,
        message: "Please provide valid product information",
      });
    }

    const db = getDB();

    // Store name: profile-এ থাকলে সেটাই, না থাকলে form থেকে নিয়ে save
    const users = db.collection("user");
    const userQuery = {
      _id: ObjectId.isValid(String(req.user.id))
        ? new ObjectId(String(req.user.id))
        : String(req.user.id),
    };
    const user = await users.findOne(userQuery);
    const storeName =
      user?.storeName || String(req.body.storeName || "").trim();

    if (!storeName) {
      return res.status(400).json({
        success: false,
        message: "Store name is required",
      });
    }

    if (!user?.storeName) {
      await users.updateOne(userQuery, { $set: { storeName } });
    }

    const product = {
      name: name.trim(),
      storeName,
      image: image.trim(),
      category: category.trim(),
      unit: unit.trim(),
      price: Number(price),
      discount: Number(discount),
      stock: Number(stock),
      description: typeof description === "string" ? description.trim() : "",
      managerId: String(req.user.id),
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const result = await db.collection("products").insertOne(product);

    res.status(201).json({
      success: true,
      message: "Product added successfully",
      product: {
        ...product,
        _id: result.insertedId,
      },
    });
  } catch (error) {
    console.error("Add Product Error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to add product",
    });
  }
};

// Update own product (Manager only)
const updateProduct = async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid product ID",
      });
    }

    const allowedFields = [
      "name",
      "image",
      "category",
      "unit",
      "price",
      "discount",
      "stock",
      "description",
      "isActive",
    ];

    const updates = {};

    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        updates[field] = req.body[field];
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        message: "No valid fields provided",
      });
    }

    if (updates.name !== undefined) {
      if (typeof updates.name !== "string" || !updates.name.trim()) {
        return res.status(400).json({
          success: false,
          message: "Product name is required",
        });
      }
      updates.name = updates.name.trim();
    }

    if (updates.image !== undefined) {
      if (typeof updates.image !== "string" || !updates.image.trim()) {
        return res.status(400).json({
          success: false,
          message: "Product image is required",
        });
      }
      updates.image = updates.image.trim();
    }

    if (updates.category !== undefined) {
      updates.category = String(updates.category).trim();
    }

    if (updates.unit !== undefined) {
      updates.unit = String(updates.unit).trim();
    }

    if (updates.description !== undefined) {
      updates.description = String(updates.description).trim();
    }

    if (updates.price !== undefined) {
      updates.price = Number(updates.price);

      if (!Number.isFinite(updates.price) || updates.price <= 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid price",
        });
      }
    }

    if (updates.discount !== undefined) {
      updates.discount = Number(updates.discount);

      if (
        !Number.isFinite(updates.discount) ||
        updates.discount < 0 ||
        updates.discount >= 100
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid discount",
        });
      }
    }

    if (updates.stock !== undefined) {
      updates.stock = Number(updates.stock);

      if (!Number.isInteger(updates.stock) || updates.stock < 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid stock",
        });
      }
    }

    updates.updatedAt = new Date();

    const db = getDB();

    const result = await db.collection("products").updateOne(
      {
        _id: new ObjectId(id),
        ...getManagerQuery(req.user.id),
      },
      { $set: updates },
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({
        success: false,
        message: "Product not found or you cannot edit this product",
      });
    }

    res.status(200).json({
      success: true,
      message: "Product updated successfully",
    });
  } catch (error) {
    console.error("Update Product Error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to update product",
    });
  }
};

// Delete own product (Manager only)
const deleteProduct = async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid product ID",
      });
    }

    const db = getDB();

    const result = await db.collection("products").deleteOne({
      _id: new ObjectId(id),
      ...getManagerQuery(req.user.id),
    });

    if (result.deletedCount === 0) {
      return res.status(404).json({
        success: false,
        message: "Product not found or you cannot delete this product",
      });
    }

    res.status(200).json({
      success: true,
      message: "Product deleted successfully",
    });
  } catch (error) {
    console.error("Delete Product Error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to delete product",
    });
  }
};

module.exports = {
  getProducts,
  getMyProducts,
  getSpecialOffers,
  getSingleProduct,
  addProduct,
  updateProduct,
  deleteProduct,
};
