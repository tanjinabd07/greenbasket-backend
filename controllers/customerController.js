const Stripe = require("stripe");
const { ObjectId } = require("mongodb");
const { getDB } = require("../config/db");

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// অগ্রগতির ক্রম অনুযায়ী
const FLOW = [
  "pending",
  "confirmed",
  "processing",
  "ready_for_delivery",
  "out_for_delivery",
  "delivered",
];
const CAN_CANCEL = ["pending", "confirmed"];

const idVariants = (id) => {
  const ids = [String(id)];
  if (ObjectId.isValid(String(id))) ids.push(new ObjectId(String(id)));
  return ids;
};

const storeIds = (order) => [
  ...new Set(order.items.map((i) => String(i.managerId || "")).filter(Boolean)),
];

// একাধিক store থাকলে সবচেয়ে পিছিয়ে থাকা status দেখানো হয়
const getStatus = (order) => {
  if (
    ["cancelled", "payment_failed", "inventory_issue"].includes(
      order.orderStatus,
    )
  ) {
    return order.orderStatus;
  }

  const statuses = storeIds(order).map(
    (id) => order.storeStatuses?.[id] || order.orderStatus,
  );
  if (statuses.length === 0) return order.orderStatus;

  const active = statuses.filter((s) => s !== "cancelled");
  if (active.length === 0) return "cancelled";

  return active.sort((a, b) => FLOW.indexOf(a) - FLOW.indexOf(b))[0];
};

const canCancel = (order) =>
  CAN_CANCEL.includes(getStatus(order)) &&
  order.paymentStatus !== "processing" &&
  storeIds(order).every((id) =>
    [...CAN_CANCEL, "cancelled"].includes(
      order.storeStatuses?.[id] || order.orderStatus,
    ),
  );

const findOrders = async (db, userId) => {
  const orders = await db
    .collection("orders")
    .find({ userId: String(userId) })
    .sort({ createdAt: -1 })
    .toArray();

  // পুরোনো order-এ storeName নেই, তাই manager থেকে আনা হয়
  const managerIds = [...new Set(orders.flatMap(storeIds))];
  const managers = await db
    .collection("user")
    .find(
      { _id: { $in: managerIds.flatMap(idVariants) } },
      { projection: { storeName: 1 } },
    )
    .toArray();
  const names = new Map(managers.map((m) => [String(m._id), m.storeName]));

  return orders.map((order) => ({
    _id: order._id,
    orderNumber: order.orderNumber,
    storeName: [
      ...new Set(
        order.items.map(
          (i) =>
            i.storeName ||
            names.get(String(i.managerId)) ||
            "GreenBasket Store",
        ),
      ),
    ].join(", "),
    createdAt: order.createdAt,
    totalAmount: order.totalAmount,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod || "card",
    orderStatus: getStatus(order),
    canCancel: canCancel(order),
  }));
};

const getOverview = async (req, res) => {
  try {
    const orders = await findOrders(getDB(), req.user.id);
    const count = (list) =>
      orders.filter((o) => list.includes(o.orderStatus)).length;

    const completed = count(["delivered"]);
    const cancelled = count(["cancelled", "payment_failed"]);

    res.json({
      stats: {
        totalOrders: orders.length,
        pendingOrders: orders.length - completed - cancelled,
        completedOrders: completed,
        cancelledOrders: cancelled,
      },
      recentOrders: orders.slice(0, 5),
    });
  } catch (error) {
    console.error("Customer Overview Error:", error);
    res.status(500).json({ message: "Failed to load overview." });
  }
};

const getOrders = async (req, res) => {
  try {
    res.json({ orders: await findOrders(getDB(), req.user.id) });
  } catch (error) {
    console.error("Customer Orders Error:", error);
    res.status(500).json({ message: "Failed to load orders." });
  }
};

const cancelOrder = async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ message: "Invalid order." });
    }

    const db = getDB();
    const orders = db.collection("orders");
    const order = await orders.findOne({
      _id: new ObjectId(req.params.id),
      userId: String(req.user.id),
    });

    if (!order) return res.status(404).json({ message: "Order not found." });

    if (!canCancel(order)) {
      return res
        .status(400)
        .json({ message: "This order can no longer be cancelled." });
    }

    const paid = order.paymentStatus === "paid";

    // payment না হলে Stripe page বন্ধ করা হয়, যাতে পরে pay করা না যায়
    if (!paid && order.stripeSessionId) {
      const session = await stripe.checkout.sessions.retrieve(
        order.stripeSessionId,
      );

      if (session.status === "complete") {
        return res.status(409).json({
          message: "Payment is being confirmed. Please try again shortly.",
        });
      }
      if (session.status === "open") {
        await stripe.checkout.sessions.expire(session.id);
      }
    }

    const set = {
      orderStatus: "cancelled",
      paymentStatus: paid ? "refunded" : "unpaid",
      cancelledAt: new Date(),
      updatedAt: new Date(),
    };
    for (const id of storeIds(order)) set[`storeStatuses.${id}`] = "cancelled";

    // এর মধ্যে order বদলে গেলে কিছু করা হবে না
    const claim = await orders.updateOne(
      { _id: order._id, updatedAt: order.updatedAt },
      { $set: set },
    );

    if (claim.modifiedCount === 0) {
      return res
        .status(409)
        .json({ message: "Order just changed. Please try again." });
    }

    if (paid) {
      try {
        const payment = await db
          .collection("payments")
          .findOne({ stripeSessionId: order.stripeSessionId });

        await stripe.refunds.create(
          { payment_intent: order.transactionId || payment?.transactionId },
          { idempotencyKey: `refund-${order._id}` },
        );
      } catch (error) {
        // refund না হলে order আগের অবস্থায় ফেরত
        await orders.replaceOne({ _id: order._id }, order);
        throw error;
      }
    }

    // paid অথবা COD order-এর stock ফেরত
    if (paid || order.paymentMethod === "cod") {
      if (!order.inventoryIssue) {
        for (const item of order.items) {
          // manager আগে cancel করলে stock আগেই ফেরত গেছে
          if (order.storeStatuses?.[String(item.managerId)] === "cancelled") {
            continue;
          }
          await db
            .collection("products")
            .updateOne(
              { _id: new ObjectId(item.productId) },
              { $inc: { stock: item.quantity } },
            );
        }
      }
    }

    await db
      .collection("payments")
      .updateOne(
        { orderId: order._id },
        { $set: { paymentStatus: set.paymentStatus, updatedAt: new Date() } },
      );

    res.json({
      success: true,
      message: paid
        ? "Order cancelled and payment refunded."
        : "Order cancelled.",
    });
  } catch (error) {
    console.error("Cancel Order Error:", error);
    res.status(500).json({ message: "Failed to cancel order." });
  }
};

const userQuery = (id) => ({ _id: { $in: idVariants(id) } });

const toProfile = (user) => ({
  name: user?.name || "",
  email: user?.email || "",
  image: user?.image || "",
  phone: user?.phone || "",
  address: user?.address || "",
});

const getProfile = async (req, res) => {
  try {
    const user = await getDB()
      .collection("user")
      .findOne(userQuery(req.user.id));
    res.json({ profile: toProfile(user) });
  } catch (error) {
    console.error("Customer Profile Error:", error);
    res.status(500).json({ message: "Failed to load profile." });
  }
};

const updateProfile = async (req, res) => {
  try {
    const set = { updatedAt: new Date() };

    // শুধু এই field-গুলোই বদলানো যাবে (role নয়)
    for (const key of ["name", "image", "phone", "address"]) {
      if (typeof req.body?.[key] === "string") set[key] = req.body[key].trim();
    }

    if (set.name === "") {
      return res.status(400).json({ message: "Name is required." });
    }

    await getDB()
      .collection("user")
      .updateOne(userQuery(req.user.id), { $set: set });

    res.json({ success: true, message: "Profile updated." });
  } catch (error) {
    console.error("Update Customer Profile Error:", error);
    res.status(500).json({ message: "Failed to update profile." });
  }
};

// success page এটা দিয়ে payment যাচাই করে
const getPaymentStatus = async (req, res) => {
  try {
    const order = await getDB()
      .collection("orders")
      .findOne({
        stripeSessionId: req.params.sessionId,
        userId: String(req.user.id),
      });

    if (!order) return res.status(404).json({ message: "Order not found." });

    let status = order.paymentStatus;

    if (status === "pending" || status === "processing") {
      const session = await stripe.checkout.sessions.retrieve(
        req.params.sessionId,
      );
      if (session.payment_status === "paid") status = "paid";
      else if (session.status === "expired") status = "failed";
    }

    res.json({ paymentStatus: status, orderNumber: order.orderNumber });
  } catch (error) {
    console.error("Payment Status Error:", error);
    res.status(500).json({ message: "Failed to check payment." });
  }
};

module.exports = {
  getOverview,
  getOrders,
  cancelOrder,
  getProfile,
  updateProfile,
  getPaymentStatus,
};
