const { ObjectId } = require("mongodb");
const { getDB } = require("../config/db");

// Get Admin Dashboard Overview Statistics
const getOverviewStats = async (req, res) => {
  try {
    const db = getDB();

    const collectionExists = async (name) => {
      return db.listCollections({ name }, { nameOnly: true }).hasNext();
    };

    const countIfExists = async (name, filter = {}) => {
      if (!(await collectionExists(name))) return null;
      return db.collection(name).countDocuments(filter);
    };

    const totalCustomers = await db
      .collection("user")
      .countDocuments({ role: "user" });

    const totalManagers = await db
      .collection("user")
      .countDocuments({ role: "manager" });

    const totalProducts = await db
      .collection("products")
      .countDocuments({ isActive: { $ne: false } });

    const totalStores = await countIfExists("stores");

    const totalOrders = await countIfExists("orders");

    const pendingOrders = await countIfExists("orders", {
      orderStatus: "pending",
    });

    const deliveredOrders = await countIfExists("orders", {
      orderStatus: "delivered",
    });

    let totalRevenue = null;

    if (await collectionExists("payments")) {
      const revenueResult = await db
        .collection("payments")
        .aggregate([
          { $match: { paymentStatus: "paid" } },
          {
            $group: {
              _id: null,
              total: { $sum: "$amount" },
            },
          },
        ])
        .toArray();

      totalRevenue = revenueResult[0]?.total || 0;
    }

    return res.status(200).json({
      success: true,
      stats: {
        totalCustomers,
        totalManagers,
        totalStores,
        totalProducts,
        totalOrders,
        pendingOrders,
        deliveredOrders,
        totalRevenue,
      },
    });
  } catch (error) {
    console.error("Get Overview Stats Error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to load dashboard statistics.",
    });
  }
};

// Get all Store Managers
const getAllManagers = async (req, res) => {
  try {
    const db = getDB();

    const managers = await db
      .collection("user")
      .find(
        { role: "manager" },
        {
          projection: {
            name: 1,
            email: 1,
            image: 1,
            role: 1,
            isActive: 1,
            createdAt: 1,
          },
        },
      )
      .sort({ createdAt: -1 })
      .toArray();

    return res.status(200).json({
      success: true,
      managers: managers.map((manager) => ({
        ...manager,
        isActive: manager.isActive !== false,
      })),
    });
  } catch (error) {
    console.error("Get Managers Error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to load managers.",
    });
  }
};

// Update Manager Status
const updateManagerStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { isActive } = req.body;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        message: "Invalid manager ID.",
      });
    }

    if (typeof isActive !== "boolean") {
      return res.status(400).json({
        message: "Please provide a valid account status.",
      });
    }

    const db = getDB();

    const result = await db.collection("user").updateOne(
      {
        _id: new ObjectId(id),
        role: "manager",
      },
      {
        $set: {
          isActive,
          updatedAt: new Date(),
        },
      },
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({
        message: "Manager not found.",
      });
    }

    return res.status(200).json({
      success: true,
      message: isActive
        ? "Manager account activated successfully."
        : "Manager account deactivated successfully.",
    });
  } catch (error) {
    console.error("Update Manager Status Error:", error);

    return res.status(500).json({
      message: "Failed to update manager status.",
    });
  }
};

// Get Payment Transactions
const getAllTransactions = async (req, res) => {
  try {
    const db = getDB();

    if (
      !(await db
        .listCollections({ name: "payments" }, { nameOnly: true })
        .hasNext())
    ) {
      return res.status(200).json({
        success: true,
        transactions: [],
        total: 0,
      });
    }

    const allowedStatuses = ["all", "pending", "paid", "failed", "refunded"];

    const status = String(req.query.status || "all").toLowerCase();

    if (!allowedStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: "Invalid payment status filter.",
      });
    }

    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(
      50,
      Math.max(1, Number.parseInt(req.query.limit, 10) || 10),
    );

    const match = status === "all" ? {} : { paymentStatus: status };

    const total = await db.collection("payments").countDocuments(match);

    const transactions = await db
      .collection("payments")
      .aggregate([
        { $match: match },
        { $sort: { createdAt: -1 } },
        { $skip: (page - 1) * limit },
        { $limit: limit },

        {
          $lookup: {
            from: "user",
            let: { paymentUserId: "$userId" },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $eq: [{ $toString: "$_id" }, "$$paymentUserId"],
                  },
                },
              },
              {
                $project: {
                  name: 1,
                  email: 1,
                },
              },
            ],
            as: "customer",
          },
        },

        {
          $unwind: {
            path: "$customer",
            preserveNullAndEmptyArrays: true,
          },
        },

        {
          $project: {
            _id: 1,
            orderId: 1,
            orderNumber: 1,
            transactionId: 1,
            stripeSessionId: 1,
            userId: 1,
            amount: 1,
            currency: 1,
            paymentMethod: 1,
            paymentStatus: 1,
            createdAt: 1,
            customerName: {
              $ifNull: ["$customer.name", "Unknown Customer"],
            },
            customerEmail: {
              $ifNull: ["$customer.email", "N/A"],
            },
          },
        },
      ])
      .toArray();

    return res.status(200).json({
      success: true,
      transactions,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch (error) {
    console.error("Get Transactions Error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to load transactions.",
    });
  }
};

// Admin monitoring: customers, products, orders
const listCustomers = async (req, res) => {
  try {
    const customers = await getDB()
      .collection("user")
      .find(
        { role: { $nin: ["admin", "manager"] } },
        { projection: { name: 1, email: 1, phone: 1, createdAt: 1 } },
      )
      .sort({ createdAt: -1 })
      .limit(200)
      .toArray();

    res.json({ items: customers });
  } catch (error) {
    console.error("Admin Customers Error:", error);
    res.status(500).json({ message: "Failed to load customers." });
  }
};

const listProducts = async (req, res) => {
  try {
    const products = await getDB()
      .collection("products")
      .find({ isActive: { $ne: false } })
      .sort({ createdAt: -1 })
      .limit(200)
      .toArray();

    res.json({ items: products });
  } catch (error) {
    console.error("Admin Products Error:", error);
    res.status(500).json({ message: "Failed to load products." });
  }
};

const listOrders = async (req, res) => {
  try {
    const orders = await getDB()
      .collection("orders")
      .find({})
      .sort({ createdAt: -1 })
      .limit(200)
      .toArray();

    res.json({ items: orders });
  } catch (error) {
    console.error("Admin Orders Error:", error);
    res.status(500).json({ message: "Failed to load orders." });
  }
};

module.exports = {
  listCustomers,
  listProducts,
  listOrders,
  getOverviewStats,
  getAllManagers,
  updateManagerStatus,
  getAllTransactions,
};
