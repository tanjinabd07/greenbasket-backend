const { ObjectId } = require("mongodb");
const { getDB } = require("../config/db");

const LOW_STOCK_LIMIT = 10;

const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "processing",
  "ready_for_delivery",
  "out_for_delivery",
  "delivered",
  "cancelled",
];

// payment হওয়ার আগে এই status দেওয়া যাবে না
const NEEDS_PAYMENT = [
  "processing",
  "ready_for_delivery",
  "out_for_delivery",
  "delivered",
];

// string এবং ObjectId দুই ধরনের id মেলানোর জন্য
const idVariants = (id) => {
  const ids = [String(id)];
  if (ObjectId.isValid(String(id))) ids.push(new ObjectId(String(id)));
  return ids;
};

const findUser = (db, id) =>
  db.collection("user").findOne({ _id: { $in: idVariants(id) } });

// Manager-এর নিজের product id
const getOwnProductIds = async (db, managerId) => {
  const products = await db
    .collection("products")
    .find(
      { managerId: { $in: idVariants(managerId) } },
      { projection: { _id: 1 } },
    )
    .toArray();

  return new Set(products.map((p) => String(p._id)));
};

const isOwnItem = (item, managerId, ownIds) =>
  item.managerId
    ? String(item.managerId) === String(managerId)
    : ownIds.has(String(item.productId));

const getStoreStatus = (order, managerId) => {
  const saved = order.storeStatuses?.[String(managerId)];
  if (saved) return saved;
  if (order.paymentStatus === "failed") return "cancelled";
  return ORDER_STATUSES.includes(order.orderStatus)
    ? order.orderStatus
    : "pending";
};

// এই manager-এর store-এর order, শুধু তার নিজের item সহ
const getStoreOrders = async (db, managerId) => {
  const ownIds = await getOwnProductIds(db, managerId);

  const orders = await db
    .collection("orders")
    .find({
      $or: [
        { "items.managerId": String(managerId) },
        { "items.productId": { $in: [...ownIds] } },
      ],
    })
    .sort({ createdAt: -1 })
    .toArray();

  return orders
    .map((order) => {
      const items = order.items.filter((item) =>
        isOwnItem(item, managerId, ownIds),
      );
      const total = items.reduce(
        (sum, item) => sum + item.finalPrice * item.quantity,
        0,
      );

      return {
        order,
        items,
        total: Math.round(total * 100) / 100,
        status: getStoreStatus(order, managerId),
      };
    })
    .filter((entry) => entry.items.length > 0);
};

const getOverview = async (req, res) => {
  try {
    const db = getDB();

    const products = await db
      .collection("products")
      .find({ managerId: { $in: idVariants(req.user.id) } })
      .toArray();

    const orders = await getStoreOrders(db, req.user.id);

    const totalSales = orders
      .filter(
        (o) => o.order.paymentStatus === "paid" && o.status !== "cancelled",
      )
      .reduce((sum, o) => sum + o.total, 0);

    res.json({
      success: true,
      stats: {
        totalProducts: products.length,
        availableProducts: products.filter(
          (p) => p.isActive !== false && p.stock > 0,
        ).length,
        lowStockProducts: products.filter(
          (p) => p.stock > 0 && p.stock <= LOW_STOCK_LIMIT,
        ).length,
        outOfStockProducts: products.filter((p) => p.stock <= 0).length,
        totalOrders: orders.length,
        pendingOrders: orders.filter((o) => o.status === "pending").length,
        completedOrders: orders.filter((o) => o.status === "delivered").length,
        totalSales: Math.round(totalSales * 100) / 100,
      },
    });
  } catch (error) {
    console.error("Manager Overview Error:", error);
    res.status(500).json({ message: "Failed to load statistics." });
  }
};

const getOrders = async (req, res) => {
  try {
    const db = getDB();
    const entries = await getStoreOrders(db, req.user.id);

    const userIds = [...new Set(entries.map((e) => String(e.order.userId)))];
    const users = await db
      .collection("user")
      .find(
        { _id: { $in: userIds.flatMap(idVariants) } },
        { projection: { name: 1 } },
      )
      .toArray();
    const names = new Map(users.map((u) => [String(u._id), u.name]));

    res.json({
      success: true,
      orders: entries.map(({ order, items, total, status }) => ({
        _id: order._id,
        orderNumber: order.orderNumber,
        customerName: names.get(String(order.userId)) || "Unknown Customer",
        createdAt: order.createdAt,
        totalAmount: total,
        paymentStatus: order.paymentStatus,
        paymentMethod: order.paymentMethod || "card",
        status,
        items: items.map((i) => ({ name: i.name, quantity: i.quantity })),
      })),
    });
  } catch (error) {
    console.error("Manager Orders Error:", error);
    res.status(500).json({ message: "Failed to load orders." });
  }
};

const updateOrderStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const status = String(req.body.status || "");

    if (!ObjectId.isValid(id) || !ORDER_STATUSES.includes(status)) {
      return res.status(400).json({ message: "Invalid order or status." });
    }

    const db = getDB();
    const managerId = String(req.user.id);
    const order = await db
      .collection("orders")
      .findOne({ _id: new ObjectId(id) });
    const ownIds = await getOwnProductIds(db, managerId);
    const ownItems =
      order?.items.filter((i) => isOwnItem(i, managerId, ownIds)) || [];

    if (ownItems.length === 0) {
      return res.status(404).json({ message: "Order not found." });
    }

    const current = getStoreStatus(order, managerId);

    if (current === "cancelled" || current === "delivered") {
      return res
        .status(400)
        .json({ message: `A ${current} order cannot be changed.` });
    }

    if (
      NEEDS_PAYMENT.includes(status) &&
      order.paymentStatus !== "paid" &&
      order.paymentMethod !== "cod"
    ) {
      return res
        .status(400)
        .json({ message: "Payment is not completed for this order." });
    }

    const key = `storeStatuses.${managerId}`;
    const set = { [key]: status, updatedAt: new Date() };

    // পুরো order এক store-এর হলে মূল status-ও বদলাবে
    if (ownItems.length === order.items.length) set.orderStatus = status;

    // একই সময়ে দুইবার cancel হলে stock যেন দুইবার না বাড়ে
    const result = await db
      .collection("orders")
      .updateOne(
        { _id: order._id, [key]: { $nin: ["cancelled", "delivered"] } },
        { $set: set },
      );

    if (result.modifiedCount === 0) {
      return res.status(409).json({ message: "Order was already updated." });
    }

    // payment হওয়া order cancel হলে stock ফেরত
    if (
      status === "cancelled" &&
      (order.paymentStatus === "paid" || order.paymentMethod === "cod") &&
      !order.inventoryIssue
    ) {
      for (const item of ownItems) {
        await db
          .collection("products")
          .updateOne(
            { _id: new ObjectId(item.productId) },
            { $inc: { stock: item.quantity } },
          );
      }
    }

    // COD: সব store delivery দিলে (বা cancel করলে) টাকা পাওয়া ধরা হয়
    if (order.paymentMethod === "cod" && status === "delivered") {
      const fresh = await db.collection("orders").findOne({ _id: order._id });
      const done = fresh.items.every((i) =>
        ["delivered", "cancelled"].includes(
          fresh.storeStatuses?.[String(i.managerId)],
        ),
      );

      if (done) {
        const paid = { paymentStatus: "paid", updatedAt: new Date() };
        await db
          .collection("orders")
          .updateOne({ _id: order._id }, { $set: { ...paid, paidAt: new Date() } });
        await db
          .collection("payments")
          .updateOne({ orderId: order._id }, { $set: paid });
      }
    }

    res.json({ success: true, message: "Order status updated." });
  } catch (error) {
    console.error("Update Order Status Error:", error);
    res.status(500).json({ message: "Failed to update order status." });
  }
};

const toProfile = (user) => ({
  name: user.name || "",
  email: user.email || "",
  image: user.image || "",
  phone: user.phone || "",
  address: user.address || "",
  storeName: user.storeName || "",
});

const getProfile = async (req, res) => {
  try {
    const user = await findUser(getDB(), req.user.id);
    if (!user) return res.status(404).json({ message: "User not found." });
    res.json({ success: true, profile: toProfile(user) });
  } catch (error) {
    console.error("Get Profile Error:", error);
    res.status(500).json({ message: "Failed to load profile." });
  }
};

const updateProfile = async (req, res) => {
  try {
    const updates = {};

    // শুধু এই field গুলো বদলানো যাবে (role বা email নয়)
    for (const field of ["name", "image", "phone", "address", "storeName"]) {
      if (typeof req.body[field] === "string") {
        updates[field] = req.body[field].trim().slice(0, 500);
      }
    }

    if (!updates.name) {
      return res.status(400).json({ message: "Name is required." });
    }

    const db = getDB();
    const user = await findUser(db, req.user.id);
    if (!user) return res.status(404).json({ message: "User not found." });

    updates.updatedAt = new Date();
    await db.collection("user").updateOne({ _id: user._id }, { $set: updates });

    if (updates.storeName) {
      await db
        .collection("products")
        .updateMany(
          { managerId: { $in: idVariants(req.user.id) } },
          { $set: { storeName: updates.storeName } },
        );
    }

    res.json({
      success: true,
      message: "Profile updated.",
      profile: toProfile({ ...user, ...updates }),
    });
  } catch (error) {
    console.error("Update Profile Error:", error);
    res.status(500).json({ message: "Failed to update profile." });
  }
};

// ছবি ImgBB-তে upload করে URL ফেরত দেয়
const uploadImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: "Please choose an image." });
    }

    if (!process.env.IMGBB_API_KEY) {
      return res.status(500).json({ message: "IMGBB_API_KEY is not set." });
    }

    const form = new FormData();
    form.append("image", req.file.buffer.toString("base64"));

    const response = await fetch(
      `https://api.imgbb.com/1/upload?key=${process.env.IMGBB_API_KEY}`,
      { method: "POST", body: form },
    );
    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data.error?.message || "ImgBB upload failed");
    }

    res.json({ success: true, url: data.data.url });
  } catch (error) {
    console.error("Image Upload Error:", error.message);
    res.status(500).json({ message: "Image upload failed." });
  }
};

module.exports = {
  getOverview,
  getOrders,
  updateOrderStatus,
  getProfile,
  updateProfile,
  uploadImage,
};
